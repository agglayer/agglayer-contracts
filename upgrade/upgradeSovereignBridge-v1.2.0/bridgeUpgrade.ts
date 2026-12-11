import assert from 'assert';
import hre, { artifacts, ethers } from 'hardhat';
import { assertCompatibleStorage } from '../../tools/bridgeCompatibility/storageLayout';
import { assertExpectedBridgeL2Abi } from '../../tools/bridgeCompatibility/bridgeL2Changes';
import l1Baseline from '../previousVersions/bridge/snapshots/AgglayerBridge.v1.1.0.json';
import baseline from '../previousVersions/bridge/snapshots/AgglayerBridgeL2.v1.2.0.json';
import baselineV1220 from '../previousVersions/bridge/snapshots/AgglayerBridgeL2.v1.2.0-v12.2.0.json';
import baselineFromEtrog from '../previousVersions/bridge/snapshots/AgglayerBridgeL2FromEtrog.v1.2.0.json';
import {
    ImmutableReferences,
    PreviousImplementation,
    checkBridgeConstructorDeployments,
    matchesRuntimeBytecode,
    readAddressImmutable,
    preflightProxyUpgrade,
    buildProxyUpgradeOperation,
} from '../bridgeUpgradeUtils';

export { matchesRuntimeBytecode } from '../bridgeUpgradeUtils';

export const TARGET_BRIDGE_VERSION = 'v1.3.0';
export const BRIDGE_CONTRACT = 'contracts/sovereignChains/AgglayerBridgeL2.sol:AgglayerBridgeL2';
export const MODULE_CONTRACT = 'contracts/sovereignChains/AgglayerBridgeL2Module.sol:AgglayerBridgeL2Module';

/**
 * Archived builds that answer version() == "v1.2.0" and can be upgraded to v1.3.0. Each one is a byte-exact
 * reproduction of a live implementation (immutables excluded); all share the same storage layout.
 * - AgglayerBridgeL2 v12.2.3 (optimizer runs 9): the reference baseline, e.g. katana (mainnet 20)
 * - AgglayerBridgeL2 v12.2.0 (optimizer runs 10): tajirchain-mainnet (28), tajir-testnet (cardona 62)
 * - AgglayerBridgeL2FromEtrog v12.2.3 (optimizer runs 9): chains upgraded from Etrog, e.g. billions-testnet (cardona 32)
 */
export const ACCEPTED_BASELINES: (PreviousImplementation & { storageLayout: any })[] = [
    { ...baseline, name: 'AgglayerBridgeL2 v1.2.0 (v12.2.3)' },
    { ...baselineV1220, name: 'AgglayerBridgeL2 v1.2.0 (v12.2.0)' },
    { ...baselineFromEtrog, name: 'AgglayerBridgeL2FromEtrog v1.2.0 (v12.2.3)' },
];

export interface BridgeUpgradeParameters {
    bridgeL2Address: string;
    expectedChainId: number | string;
    expectedBridgeVersion?: string;
    timelockDelay?: number | string;
    timelockSalt?: string;
}

export async function checkBridgeArtifacts() {
    assert(!(hre as any).__SOLIDITY_COVERAGE_RUNNING, 'Cannot prepare upgrades with coverage artifacts');
    const buildInfo = await artifacts.getBuildInfo(BRIDGE_CONTRACT);
    assert(buildInfo, 'Compile the bridge with Hardhat first');
    const bridge = buildInfo.output.contracts[baseline.sourceName][baseline.contractName] as any;
    // Constructor-deployed dependencies use this compilation job, not standalone artifact overrides.
    const [moduleSource, moduleName] = MODULE_CONTRACT.split(':');
    const module = buildInfo.output.contracts[moduleSource][moduleName] as any;
    const { settings } = buildInfo.input;
    assert(buildInfo.solcVersion === '0.8.28', 'Unexpected Solidity compiler');
    assert(settings.evmVersion === 'shanghai', 'L2 artifacts must target Shanghai');
    assert(settings.optimizer?.enabled && settings.optimizer.runs === 9, 'Unexpected bridge optimizer settings');
    assert(!settings.viaIR, 'Unexpected via-IR bridge artifact');
    assertExpectedBridgeL2Abi(bridge.abi, baseline.abi);
    // Every accepted v1.2.0 build must upgrade to the same v1.3.0 layout
    ACCEPTED_BASELINES.forEach((accepted) => assertCompatibleStorage(accepted.storageLayout, bridge.storageLayout));

    // L1 stays deployed unchanged; its layout is checked as the inherited prefix of L2 storage.
    const parentBuild = await artifacts.getBuildInfo(`${l1Baseline.sourceName}:${l1Baseline.contractName}`);
    assert(parentBuild, 'Compile AgglayerBridge with Hardhat first');
    const parent = parentBuild.output.contracts[l1Baseline.sourceName][l1Baseline.contractName] as any;
    assert.deepStrictEqual(parent.abi, l1Baseline.abi, 'L1 bridge ABI differs from v1.1.0');
    assertCompatibleStorage(l1Baseline.storageLayout, parent.storageLayout);
    assertCompatibleStorage(parent.storageLayout, bridge.storageLayout);

    // Ignore only solc's owning-contract labels, including those on nested struct members.
    const normalizeLayout = (layout: any) =>
        JSON.parse(JSON.stringify(layout, (key, value) => (key === 'contract' ? undefined : value)));
    assert.deepStrictEqual(
        normalizeLayout(bridge.storageLayout),
        normalizeLayout(module.storageLayout),
        'Bridge and module storage layouts differ',
    );
    // The bridge embeds module creation code, so runtime and combined initcode limits both matter.
    const sizes = {
        bridgeRuntime: bridge.evm.deployedBytecode.object.length / 2,
        bridgeInitcode: bridge.evm.bytecode.object.length / 2,
        moduleRuntime: module.evm.deployedBytecode.object.length / 2,
        moduleInitcode: module.evm.bytecode.object.length / 2,
    };
    assert(sizes.bridgeRuntime < 20_000, 'Bridge exceeds the 20,000-byte runtime budget');
    assert(sizes.moduleRuntime <= 24_576, 'Module exceeds EIP-170');
    assert(sizes.bridgeInitcode <= 49_152 && sizes.moduleInitcode <= 49_152, 'Initcode exceeds EIP-3860');
    return { buildInfo, bridge, module, sizes };
}

export async function preflightBridgeUpgrade(parameters: BridgeUpgradeParameters) {
    const preflight = await preflightProxyUpgrade(
        { ...parameters, bridgeAddress: parameters.bridgeL2Address },
        ACCEPTED_BASELINES,
        TARGET_BRIDGE_VERSION,
    );
    const { sizes } = await checkBridgeArtifacts();
    return {
        ...preflight,
        bridgeL2Address: preflight.bridgeAddress,
        sizes,
    };
}

export async function checkDeployedBridgeImplementation(address: string) {
    const { bridge, module, buildInfo } = await checkBridgeArtifacts();
    const code = await ethers.provider.getCode(address);
    assert(matchesRuntimeBytecode(code, bridge.evm.deployedBytecode), 'New implementation bytecode mismatch');
    const implementation = new ethers.Contract(address, ['function version() view returns (string)'], ethers.provider);
    assert((await implementation.version()) === TARGET_BRIDGE_VERSION, 'New implementation version mismatch');
    // Generic runtime matching masks immutables: check every constructor-deployed contract they point to.
    const { wrappedTokenBridgeImplementation, bridgeLib } = await checkBridgeConstructorDeployments(
        address,
        code,
        bridge.evm.deployedBytecode,
        buildInfo,
    );
    // The module is created after TokenWrappedBridgeUpgradeable and BridgeLib (AgglayerBridge constructor)
    const moduleAddress = readAddressImmutable(code, bridge.evm.deployedBytecode, buildInfo, 'bridgeModule');
    const expectedModuleAddress = ethers.getCreateAddress({ from: address, nonce: 3 });
    assert(
        moduleAddress === expectedModuleAddress,
        `bridgeModule is ${moduleAddress}, not the module created by the implementation (${expectedModuleAddress})`,
    );
    const moduleCode = await ethers.provider.getCode(moduleAddress);
    assert(matchesRuntimeBytecode(moduleCode, module.evm.deployedBytecode), 'Deployed module bytecode mismatch');
    // Check the self-address guard separately because generic runtime matching masks immutables.
    const selfReferences = Object.values(module.evm.deployedBytecode.immutableReferences as ImmutableReferences).flat();
    assert(
        selfReferences.every(
            ({ start, length }) =>
                ethers.dataSlice(moduleCode, start, start + length) ===
                ethers.zeroPadValue(moduleAddress.toLowerCase(), 32),
        ),
        'Module delegatecall guard immutable is incorrect',
    );
    return {
        moduleAddress,
        wrappedTokenBridgeImplementation,
        bridgeLib,
        implementationCodeHash: ethers.keccak256(code),
        moduleCodeHash: ethers.keccak256(moduleCode),
    };
}

export function buildBridgeUpgradeOperation(
    preflight: Awaited<ReturnType<typeof preflightBridgeUpgrade>>,
    implementationAddress: string,
) {
    return buildProxyUpgradeOperation(preflight, implementationAddress);
}

/**
 * Rebuild the timelock operation of a prepared upgrade from onchain data and require it to be byte-equal to the one
 * in upgrade_output.json, before anything is sent. The shadow fork test would otherwise execute whatever calldata the
 * output holds (e.g. the upgrade plus a ProxyAdmin ownership transfer) and still pass its post-upgrade checks.
 * Run it on a chain at the block the output was prepared at (`implementationDeployBlockNumber`).
 * @param output upgrade_output.json written by upgradeSovereignBridge.ts
 */
export async function checkPreparedBridgeUpgrade(output: any) {
    const { chainId } = await ethers.provider.getNetwork();
    const preflight = await preflightBridgeUpgrade({
        bridgeL2Address: output.inputs.bridgeL2Address,
        // The fork runs under the local chain ID; the caller checks the source chain ID
        expectedChainId: chainId.toString(),
        timelockDelay: output.timelockDelay,
        timelockSalt: output.salt,
    });
    const operation = buildBridgeUpgradeOperation(preflight, output.bridgeImplementationAddress);
    assert(preflight.proxyAdminAddress === output.proxyAdminAddress, 'Output ProxyAdmin is not the proxy admin');
    assert(
        preflight.timelockContractAddress === output.timelockContractAddress,
        'Output timelock is not the ProxyAdmin owner',
    );
    assert(
        preflight.previousImplementationAddress === output.previousImplementationAddress,
        'Output previous implementation is not the proxy implementation',
    );
    assert(output.operationId === operation.operationId, 'Output operationId is not the expected upgrade operation');
    assert(output.scheduleData === operation.scheduleData, 'Output scheduleData is not the expected upgrade operation');
    assert(output.executeData === operation.executeData, 'Output executeData is not the expected upgrade operation');
    assert.deepStrictEqual(
        output.decodedScheduleData,
        operation.decodedScheduleData,
        'Output decodedScheduleData is not the expected upgrade operation',
    );
    return { preflight, operation };
}
