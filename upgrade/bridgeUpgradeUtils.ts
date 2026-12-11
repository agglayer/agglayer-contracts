import assert from 'assert';
import { ethers, upgrades } from 'hardhat';

export type ImmutableReferences = Record<string, { start: number; length: number }[]>;
export type RuntimeTemplate = { object: string; immutableReferences?: ImmutableReferences };

export interface ProxyUpgradeParameters {
    bridgeAddress: string;
    expectedChainId: number | string;
    expectedBridgeVersion?: string;
    timelockDelay?: number | string;
    timelockSalt?: string;
}

export interface PreviousImplementation {
    // Identifies the archived build when several builds answer the same version() (e.g. its release tag)
    name?: string;
    version: string;
    deployedBytecode: string;
    immutableReferences: ImmutableReferences;
}

export function matchesRuntimeBytecode(code: string, template: RuntimeTemplate) {
    const expected = ethers.getBytes(`0x${template.object}`);
    const actual = ethers.getBytes(code);
    if (expected.length !== actual.length) return false;
    // Only compiler-recorded immutables may vary; metadata and executable bytes must still match.
    Object.values(template.immutableReferences ?? {})
        .flat()
        .forEach(({ start, length }) => {
            expected.fill(0, start, start + length);
            actual.fill(0, start, start + length);
        });
    return ethers.hexlify(actual) === ethers.hexlify(expected);
}

/**
 * Preflight a proxy upgrade from one of the archived builds of the source version.
 * @param baselines accepted archived builds; all must share version(). The implementation must match one exactly
 *  (only compiler-recorded immutables are masked).
 */
export async function preflightProxyUpgrade(
    parameters: ProxyUpgradeParameters,
    baselines: PreviousImplementation | PreviousImplementation[],
    targetVersion: string,
) {
    const accepted = Array.isArray(baselines) ? baselines : [baselines];
    assert(accepted.length > 0, 'No archived baseline');
    const [baseline] = accepted;
    assert(
        accepted.every((entry) => entry.version === baseline.version),
        'Archived baselines must share the same version',
    );
    assert(parameters.expectedChainId !== undefined, 'expectedChainId is required');
    const { chainId } = await ethers.provider.getNetwork();
    assert(chainId === BigInt(parameters.expectedChainId), 'Unexpected chain ID');
    const bridgeAddress = ethers.getAddress(parameters.bridgeAddress);
    assert((await ethers.provider.getCode(bridgeAddress)) !== '0x', 'Bridge proxy has no bytecode');
    const bridge = new ethers.Contract(bridgeAddress, ['function version() view returns (string)'], ethers.provider);
    const sourceVersion: string = await bridge.version();
    assert(
        sourceVersion === baseline.version,
        `Unsupported bridge version: ${sourceVersion}; expected ${baseline.version}`,
    );
    assert(sourceVersion === (parameters.expectedBridgeVersion ?? baseline.version), 'Unexpected bridge version');
    // A version string alone does not prove this implementation uses the archived layout.
    const previousImplementationAddress = await upgrades.erc1967.getImplementationAddress(bridgeAddress);
    const previousCode = await ethers.provider.getCode(previousImplementationAddress);
    const previousBuild = accepted.find((entry) =>
        matchesRuntimeBytecode(previousCode, {
            object: entry.deployedBytecode.slice(2),
            immutableReferences: entry.immutableReferences,
        }),
    );
    assert(previousBuild, `Existing implementation does not match any archived ${baseline.version} Hardhat bytecode`);
    // Read the target proxy directly; a local manifest can describe a different ProxyAdmin.
    const proxyAdminAddress = await upgrades.erc1967.getAdminAddress(bridgeAddress);
    assert((await ethers.provider.getCode(proxyAdminAddress)) !== '0x', 'Expected a ProxyAdmin contract');
    const proxyAdmin = new ethers.Contract(
        proxyAdminAddress,
        [
            'function owner() view returns (address)',
            'function getProxyImplementation(address proxy) view returns (address)',
            'function getProxyAdmin(address proxy) view returns (address)',
        ],
        ethers.provider,
    );
    assert(
        (await proxyAdmin.getProxyImplementation(bridgeAddress)) === previousImplementationAddress,
        'ProxyAdmin does not control the expected implementation',
    );
    assert(
        (await proxyAdmin.getProxyAdmin(bridgeAddress)) === proxyAdminAddress,
        'ProxyAdmin does not control the proxy',
    );
    const timelockContractAddress: string = await proxyAdmin.owner();
    assert(
        (await ethers.provider.getCode(timelockContractAddress)) !== '0x',
        'ProxyAdmin owner must be a timelock contract',
    );
    const timelock = new ethers.Contract(
        timelockContractAddress,
        ['function getMinDelay() view returns (uint256)'],
        ethers.provider,
    );
    const minimumDelay: bigint = await timelock.getMinDelay();
    const timelockDelay = BigInt(parameters.timelockDelay ?? minimumDelay);
    assert(timelockDelay >= minimumDelay, 'Requested timelock delay is below the on-chain minimum');
    const salt =
        parameters.timelockSalt ??
        ethers.id(`${chainId}:${bridgeAddress}:${previousImplementationAddress}:${targetVersion}`);
    assert(ethers.isHexString(salt, 32), 'timelockSalt must be bytes32');
    return {
        chainId: chainId.toString(),
        bridgeAddress,
        sourceVersion,
        targetVersion,
        previousImplementationAddress,
        previousImplementationCodeHash: ethers.keccak256(previousCode),
        previousBuild: previousBuild.name ?? previousBuild.version,
        proxyAdminAddress,
        timelockContractAddress,
        timelockDelay: timelockDelay.toString(),
        salt,
    };
}

export function buildProxyUpgradeOperation(
    preflight: Pick<
        Awaited<ReturnType<typeof preflightProxyUpgrade>>,
        'bridgeAddress' | 'proxyAdminAddress' | 'salt' | 'timelockDelay'
    >,
    implementationAddress: string,
) {
    // The OZ v4 upgrade path changes only the implementation pointer; no reinitializer is needed.
    const proxyAdminInterface = new ethers.Interface(['function upgrade(address proxy, address implementation)']);
    const timelockInterface = new ethers.Interface([
        'function schedule(address target,uint256 value,bytes data,bytes32 predecessor,bytes32 salt,uint256 delay)',
        'function execute(address target,uint256 value,bytes data,bytes32 predecessor,bytes32 salt)',
    ]);
    const upgradeData = proxyAdminInterface.encodeFunctionData('upgrade', [
        preflight.bridgeAddress,
        implementationAddress,
    ]);
    const operation = [preflight.proxyAdminAddress, 0, upgradeData, ethers.ZeroHash, preflight.salt];
    const operationId = ethers.keccak256(
        ethers.AbiCoder.defaultAbiCoder().encode(['address', 'uint256', 'bytes', 'bytes32', 'bytes32'], operation),
    );
    return {
        operationId,
        scheduleData: timelockInterface.encodeFunctionData('schedule', [...operation, preflight.timelockDelay]),
        executeData: timelockInterface.encodeFunctionData('execute', operation),
        decodedScheduleData: {
            target: preflight.proxyAdminAddress,
            value: '0',
            data: upgradeData,
            predecessor: ethers.ZeroHash,
            salt: preflight.salt,
            delay: preflight.timelockDelay,
            decodedData: {
                signature: 'upgrade(address,address)',
                proxy: preflight.bridgeAddress,
                implementation: implementationAddress,
            },
        },
    };
}

const TOKEN_WRAPPED_CONTRACT = ['contracts/lib/TokenWrappedBridgeUpgradeable.sol', 'TokenWrappedBridgeUpgradeable'];
const BRIDGE_LIB_CONTRACT = ['contracts/lib/BridgeLib.sol', 'BridgeLib'];

/**
 * Read an address immutable from deployed runtime bytecode. Generic runtime matching masks immutables, so their
 * values must be read back and checked separately. Every reference of the immutable must hold the same word.
 * @param code deployed runtime bytecode
 * @param template compiler output of the contract (`evm.deployedBytecode`)
 * @param buildInfo Hardhat build-info the template comes from
 * @param name immutable variable name
 */
export function readAddressImmutable(code: string, template: RuntimeTemplate, buildInfo: any, name: string) {
    const ids: string[] = [];
    const findDeclarations = (node: any) => {
        if (!node || typeof node !== 'object') return;
        if (node.nodeType === 'VariableDeclaration' && node.mutability === 'immutable' && node.name === name) {
            ids.push(String(node.id));
        }
        Object.values(node).forEach(findDeclarations);
    };
    Object.values(buildInfo.output.sources).forEach((source: any) => findDeclarations(source.ast));
    const referenced = ids.filter((id) => template.immutableReferences?.[id]?.length);
    assert(referenced.length === 1, `Immutable ${name} reference is missing or ambiguous`);
    const references = template.immutableReferences![referenced[0]];
    const word = ethers.dataSlice(code, references[0].start, references[0].start + references[0].length);
    assert(
        references.every(({ start, length }) => ethers.dataSlice(code, start, start + length) === word),
        `Immutable ${name} references disagree`,
    );
    assert(ethers.dataSlice(word, 0, 12) === ethers.ZeroHash.slice(0, 26), `Immutable ${name} is not an address`);
    return ethers.getAddress(ethers.dataSlice(word, 12));
}

/**
 * Check the contracts the AgglayerBridge constructor deploys, in this order: TokenWrappedBridgeUpgradeable
 * (`wrappedTokenBridgeImplementation`, CREATE nonce 1) and BridgeLib (`bridgeLib`, CREATE nonce 2).
 * Each immutable must point to the contract created by the implementation itself, and that contract must carry
 * the runtime bytecode of the same build-info. Otherwise an implementation with the genuine runtime but other
 * immutables would pass the runtime check, and every wrapped token created after the upgrade would point to an
 * implementation chosen by whoever deployed it.
 * @param implementationAddress bridge implementation address
 * @param code bridge implementation runtime bytecode
 * @param template compiler output of the bridge (`evm.deployedBytecode`)
 * @param buildInfo Hardhat build-info the bridge was compiled in
 */
export async function checkBridgeConstructorDeployments(
    implementationAddress: string,
    code: string,
    template: RuntimeTemplate,
    buildInfo: any,
) {
    const result: Record<string, string> = {};
    const dependencies: [string, number, string[]][] = [
        ['wrappedTokenBridgeImplementation', 1, TOKEN_WRAPPED_CONTRACT],
        ['bridgeLib', 2, BRIDGE_LIB_CONTRACT],
    ];
    // eslint-disable-next-line no-restricted-syntax
    for (const [name, nonce, [sourceName, contractName]] of dependencies) {
        const address = readAddressImmutable(code, template, buildInfo, name);
        const expected = ethers.getCreateAddress({ from: implementationAddress, nonce });
        assert(
            address === expected,
            `${name} is ${address}, not the ${contractName} created by the implementation (${expected})`,
        );
        const artifact = buildInfo.output.contracts[sourceName]?.[contractName];
        assert(artifact, `${contractName} is missing from the bridge build-info`);
        // eslint-disable-next-line no-await-in-loop
        const dependencyCode = await ethers.provider.getCode(address);
        assert(
            matchesRuntimeBytecode(dependencyCode, artifact.evm.deployedBytecode),
            `${contractName} bytecode mismatch`,
        );
        result[name] = address;
    }
    return result as { wrappedTokenBridgeImplementation: string; bridgeLib: string };
}

const TIMELOCK_ROLES = ['TIMELOCK_ADMIN_ROLE', 'PROPOSER_ROLE', 'EXECUTOR_ROLE', 'CANCELLER_ROLE'];

/**
 * Read the governance state an upgrade batch must not change: the ERC-1967 admin of each proxy, the ProxyAdmin
 * owner, the timelock min delay, and the timelock roles of the given accounts (the open executor role included).
 * Take it before scheduling and compare it after executing: matching the upgraded implementation and storage does
 * not show that the batch made no other call.
 * @param proxies upgraded proxies
 * @param proxyAdminAddress ProxyAdmin of the proxies
 * @param timelockAddress timelock that owns the ProxyAdmin
 * @param accounts accounts whose timelock roles are recorded
 */
export async function readGovernanceState(
    proxies: string[],
    proxyAdminAddress: string,
    timelockAddress: string,
    accounts: string[],
) {
    const proxyAdmin = new ethers.Contract(
        proxyAdminAddress,
        ['function owner() view returns (address)'],
        ethers.provider,
    );
    const timelock = new ethers.Contract(
        timelockAddress,
        [
            'function getMinDelay() view returns (uint256)',
            'function hasRole(bytes32 role,address account) view returns (bool)',
        ],
        ethers.provider,
    );
    const roles: Record<string, boolean> = {};
    // eslint-disable-next-line no-restricted-syntax
    for (const account of [...accounts, timelockAddress, ethers.ZeroAddress]) {
        // eslint-disable-next-line no-restricted-syntax
        for (const role of TIMELOCK_ROLES) {
            // eslint-disable-next-line no-await-in-loop
            roles[`${role}:${ethers.getAddress(account)}`] = await timelock.hasRole(ethers.id(role), account);
        }
    }
    return {
        proxyAdmins: await Promise.all(proxies.map((proxy) => upgrades.erc1967.getAdminAddress(proxy))),
        proxyAdminOwner: (await proxyAdmin.owner()) as string,
        minDelay: ((await timelock.getMinDelay()) as bigint).toString(),
        roles,
    };
}
