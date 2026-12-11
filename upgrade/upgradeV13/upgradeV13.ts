/* eslint-disable no-await-in-loop, no-restricted-syntax */
import assert from 'assert';
import path = require('path');
import fs = require('fs');
import * as dotenv from 'dotenv';
import hre, { artifacts, ethers, upgrades } from 'hardhat';
import { logger } from '../../src/logger';
import { checkParams, getProviderAdjustingMultiplierGas, getDeployerFromParameters } from '../../src/utils';
import { assertCompatibleStorage } from '../../tools/bridgeCompatibility/storageLayout';
import l1BridgeBaseline from '../previousVersions/bridge/snapshots/AgglayerBridge.v1.1.0.l1.json';
import { matchesRuntimeBytecode, RuntimeTemplate } from '../bridgeUpgradeUtils';
import { genTimelockOperation, genTimelockBatchOperation, decodeScheduleBatchData, trackVerification } from '../utils';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

export const PREVIOUS_VERSIONS = {
    rollupManager: 'v1.0.0',
    bridge: 'v1.1.0',
    aggchainFEP: 'v3.0.0',
};

export const TARGET_VERSIONS = {
    rollupManager: 'v2.0.0',
    bridge: 'v1.1.1',
    aggchainFEP: 'v3.1.0',
    aggchainECDSAMultisig: 'v1.1.0',
};

export const VerifierType = {
    StateTransition: 0n,
    Pessimistic: 1n,
    ALGateway: 2n,
};

// AGGCHAIN_TYPE of AggchainFEP (AggchainECDSAMultisig is 0x0000)
const AGGCHAIN_TYPE_FEP = '0x0001';
// AggchainFEP v3.0.0 proxies are initialized up to version 3 (v3.1.0 has no migration initializer)
const FEP_V3_INITIALIZED_VERSION = 3n;

/**
 * Functions of the L1 AgglayerBridge v1.1.0 build deployed on L1 (agglayer-contracts v12.1.x) that v1.1.1 no longer has.
 * Any other ABI difference between the deployed build and the new implementation makes the script fail.
 */
export const L1_BRIDGE_REMOVED_FUNCTIONS = [
    'BRIDGE_VERSION()',
    'calculateRoot(bytes32,bytes32[32],uint32)',
    'getLeafValue(uint8,uint32,address,uint32,address,uint256,bytes32)',
    'initialize()',
    'proxiedTokensManager()',
    'verifyMerkleProof(bytes32,bytes32[32],uint32,bytes32)',
    'wrappedTokenBytecodeStorer()',
];

const ERC1967_IMPLEMENTATION_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const ERC1967_ADMIN_SLOT = '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103';

export interface UpgradeV13Parameters {
    rollupManagerAddress: string;
    timelockDelay?: number | string;
    timelockSalt?: string;
    // Allow upgrading when Pessimistic (verifierType 1) rollups exist. AgglayerManager v2.0.0 can no longer verify them.
    allowPessimisticRollups?: boolean;
    maxFeePerGas?: string;
    maxPriorityFeePerGas?: string;
    multiplierGas?: string;
    deployerPvtKey?: string;
}

const addressFromSlot = (word: string) => ethers.getAddress(ethers.dataSlice(word, 12));

export async function readImplementation(proxy: string) {
    return addressFromSlot(await ethers.provider.getStorage(proxy, ERC1967_IMPLEMENTATION_SLOT));
}

async function initializedVersion(contractAddress: string) {
    // OpenZeppelin v4 Initializable: uint8 _initialized at the lowest byte of slot 0
    return BigInt(await ethers.provider.getStorage(contractAddress, 0)) & 0xffn;
}

const abiEntryKey = (entry: any) => {
    const type = (input: any): string =>
        input.type.startsWith('tuple')
            ? `(${input.components.map(type).join(',')})${input.type.slice('tuple'.length)}`
            : input.type;
    return `${entry.type} ${entry.name ?? ''}(${(entry.inputs ?? []).map(type).join(',')})`;
};

/**
 * Check the new AgglayerBridge build against the v1.1.0 build deployed on L1:
 * - storage layout compatible
 * - ABI unchanged except the functions listed in L1_BRIDGE_REMOVED_FUNCTIONS
 * @param current compiler output of the new AgglayerBridge (abi and storageLayout)
 */
export function checkL1BridgeCompatibility(current: { abi: any[]; storageLayout: any }) {
    assertCompatibleStorage(l1BridgeBaseline.storageLayout as any, current.storageLayout);

    const previous = new Map(l1BridgeBaseline.abi.map((entry: any) => [abiEntryKey(entry), entry]));
    const next = new Map(current.abi.map((entry: any) => [abiEntryKey(entry), entry]));
    const removed = [...previous.keys()].filter((key) => !next.has(key)).sort();
    const added = [...next.keys()].filter((key) => !previous.has(key)).sort();
    const changed = [...previous.keys()].filter(
        (key) => next.has(key) && JSON.stringify(previous.get(key)) !== JSON.stringify(next.get(key)),
    );
    assert.deepStrictEqual(
        removed,
        L1_BRIDGE_REMOVED_FUNCTIONS.map((signature) => `function ${signature}`).sort(),
        'AgglayerBridge removes functions other than the declared ones',
    );
    assert.deepStrictEqual(added, [], 'AgglayerBridge adds ABI entries');
    assert.deepStrictEqual(changed, [], 'AgglayerBridge changes ABI entries');
}

/**
 * Check that the L1 bridge implementation is the archived v1.1.0 build.
 * Executable bytes must match exactly (immutables zeroed). The metadata hash may differ (spec runs a build of the
 * same code from other source text): that is logged.
 * @param bridgeAddress L1 bridge proxy
 * @returns the implementation address
 */
export async function checkL1BridgeImplementation(bridgeAddress: string) {
    const implementation = await readImplementation(bridgeAddress);
    const code = await ethers.provider.getCode(implementation);
    const template: RuntimeTemplate = {
        object: l1BridgeBaseline.deployedBytecode.slice(2),
        immutableReferences: l1BridgeBaseline.immutableReferences,
    };
    if (matchesRuntimeBytecode(code, template)) {
        return implementation;
    }
    // Drop the CBOR metadata (its length is in the last 2 bytes) and compare the executable bytes
    const withoutMetadata = (hex: string) => {
        const bytes = ethers.getBytes(hex);
        const metadataLength = (bytes[bytes.length - 2] << 8) + bytes[bytes.length - 1] + 2;
        return ethers.hexlify(bytes.slice(0, bytes.length - metadataLength));
    };
    const expected = `0x${template.object}`;
    assert(
        ethers.dataLength(code) === ethers.dataLength(expected) &&
            matchesRuntimeBytecode(withoutMetadata(code), {
                object: withoutMetadata(expected).slice(2),
                immutableReferences: template.immutableReferences,
            }),
        `L1 bridge implementation ${implementation} is not the archived AgglayerBridge ${l1BridgeBaseline.version} build`,
    );
    logger.warn(`L1 bridge implementation ${implementation}: same code as the archived build, different metadata hash`);
    return implementation;
}

/**
 * Implementations deployed by upgradeV13 to verify on Etherscan, with their constructor arguments
 * @param deployed addresses written to the output (deployedContracts)
 * @param managerConstructorArgs AgglayerManager constructor arguments
 * @param aggchainArgs AggchainFEP / AggchainECDSAMultisig constructor arguments
 */
export function implementationsToVerify(
    deployed: Record<string, string>,
    managerConstructorArgs: string[],
    aggchainArgs: string[],
): [string, string, unknown[]][] {
    return [
        ['AgglayerManager', deployed.rollupManagerImplementation, managerConstructorArgs],
        ['AgglayerBridge', deployed.bridgeImplementation, []],
        ['AggchainFEP', deployed.aggchainFEPImplementation, aggchainArgs],
        ['AggchainECDSAMultisig', deployed.aggchainECDSAMultisigImplementation, aggchainArgs],
        ['TokenWrappedBridgeUpgradeable', deployed.wrappedTokenBridgeImplementation, []],
        ['BridgeLib', deployed.bridgeLib, []],
    ];
}

/**
 * Verify the implementations on Etherscan, one after the other
 * @param implementations [name, address, constructor arguments]
 * @param waitTimeSeconds wait before each verification
 * @returns per contract: "OK", or the failure details
 */
export async function verifyImplementations(
    implementations: [string, string, unknown[]][],
    waitTimeSeconds = 20,
): Promise<Record<string, unknown>> {
    const verification: Record<string, unknown> = {};
    for (const [name, address, constructorArgs] of implementations) {
        verification[name] = await trackVerification(name, address, constructorArgs, waitTimeSeconds);
    }
    return verification;
}

/**
 * Check the storage layout of the new implementations against the deployed ones
 */
export async function checkStorageLayouts(managerConstructorArgs: string[]) {
    assert(!(hre as any).__SOLIDITY_COVERAGE_RUNNING, 'Cannot prepare upgrades with coverage artifacts');

    // AgglayerManager v1.0.0 (SC v12) is kept in contracts/previousVersions/v12
    const previousManagerFactory = await ethers.getContractFactory('AgglayerManagerV12');
    const managerFactory = await ethers.getContractFactory('AgglayerManager');
    // constructorArgs is read at runtime (deploy data) but missing from the plugin's ValidationOptions type
    const validationOptions = {
        kind: 'transparent' as const,
        constructorArgs: managerConstructorArgs,
        unsafeAllow: ['constructor' as const, 'state-variable-immutable' as const],
    };
    await upgrades.validateUpgrade(previousManagerFactory, managerFactory, validationOptions);

    // AgglayerBridge v1.1.0 deployed on L1 is kept as a frozen snapshot in upgrade/previousVersions/bridge
    const buildInfo = await artifacts.getBuildInfo('contracts/AgglayerBridge.sol:AgglayerBridge');
    assert(buildInfo, 'Compile AgglayerBridge with Hardhat first');
    checkL1BridgeCompatibility(buildInfo.output.contracts['contracts/AgglayerBridge.sol'].AgglayerBridge as any);
}

/**
 * Deploy the SC v13 L1 implementations and build the timelock batch that upgrades:
 * - AgglayerManager v1.0.0 -> v2.0.0 (no initializer)
 * - AgglayerBridge v1.1.0 -> v1.1.1 (no initializer)
 * - new rollup types for AggchainFEP v3.1.0 and AggchainECDSAMultisig
 * - every AggchainFEP v3.0.0 rollup -> the new AggchainFEP rollup type (no initializer)
 * AgglayerGER and AgglayerGateway have no functional changes in SC v13, they are not upgraded.
 */
export async function upgradeV13(upgradeParameters: UpgradeV13Parameters) {
    checkParams(upgradeParameters, ['rollupManagerAddress']);
    const rollupManagerAddress = ethers.getAddress(upgradeParameters.rollupManagerAddress);
    const salt = upgradeParameters.timelockSalt || ethers.ZeroHash;

    const currentProvider = getProviderAdjustingMultiplierGas(upgradeParameters, ethers);
    const deployer = await getDeployerFromParameters(currentProvider, upgradeParameters, ethers);
    logger.info(`Deploying implementations with: ${deployer.address}`);

    // Load onchain addresses from the rollup manager
    const rollupManagerContract = (await ethers.getContractAt('AgglayerManager', rollupManagerAddress)) as any;
    const globalExitRootAddress = await rollupManagerContract.globalExitRootManager();
    const polAddress = await rollupManagerContract.pol();
    const bridgeAddress = await rollupManagerContract.bridgeAddress();
    const aggLayerGatewayAddress = await rollupManagerContract.aggLayerGateway();
    const managerConstructorArgs = [globalExitRootAddress, polAddress, bridgeAddress, aggLayerGatewayAddress];

    logger.info(`Bridge: ${bridgeAddress}`);
    logger.info(`Global exit root manager: ${globalExitRootAddress}`);
    logger.info(`AggLayer Gateway: ${aggLayerGatewayAddress}`);

    // Check the current versions
    const bridgeContract = (await ethers.getContractAt('AgglayerBridge', bridgeAddress)) as any;
    assert.equal(
        await rollupManagerContract.ROLLUP_MANAGER_VERSION(),
        PREVIOUS_VERSIONS.rollupManager,
        'Unexpected AgglayerManager version',
    );
    assert.equal(await bridgeContract.version(), PREVIOUS_VERSIONS.bridge, 'Unexpected AgglayerBridge version');
    // Two builds answer v1.1.0: the live implementation must be the archived L1 one
    const previousBridgeImplementation = await checkL1BridgeImplementation(bridgeAddress);
    logger.info(`Bridge implementation: ${previousBridgeImplementation} (archived L1 v1.1.0 build)`);

    // Both proxies share the ProxyAdmin, owned by the timelock
    const proxyAdminAddress = addressFromSlot(
        await ethers.provider.getStorage(rollupManagerAddress, ERC1967_ADMIN_SLOT),
    );
    assert.equal(
        addressFromSlot(await ethers.provider.getStorage(bridgeAddress, ERC1967_ADMIN_SLOT)),
        proxyAdminAddress,
        'Bridge and rollup manager have different ProxyAdmins',
    );
    const proxyAdmin = await ethers.getContractAt(
        ['function owner() view returns (address)', 'function upgrade(address,address)'],
        proxyAdminAddress,
    );
    const timelockAddress = await proxyAdmin.owner();
    const timelockContract = (await ethers.getContractAt('AgglayerTimelock', timelockAddress)) as any;
    // The timelock must hold the roles used by the batch
    const ADD_ROLLUP_TYPE_ROLE = ethers.id('ADD_ROLLUP_TYPE_ROLE');
    const UPDATE_ROLLUP_ROLE = ethers.id('UPDATE_ROLLUP_ROLE');
    assert(
        await rollupManagerContract.hasRole(ADD_ROLLUP_TYPE_ROLE, timelockAddress),
        'Timelock lacks ADD_ROLLUP_TYPE_ROLE',
    );
    assert(
        await rollupManagerContract.hasRole(UPDATE_ROLLUP_ROLE, timelockAddress),
        'Timelock lacks UPDATE_ROLLUP_ROLE',
    );

    // Timelock delay
    const contractMinDelay = await timelockContract.getMinDelay();
    let timelockDelay = contractMinDelay;
    if (upgradeParameters.timelockDelay !== undefined) {
        timelockDelay = BigInt(upgradeParameters.timelockDelay);
        if (timelockDelay < contractMinDelay) {
            throw new Error(
                `Timelock delay (${timelockDelay}s) is below the timelock min delay (${contractMinDelay}s)`,
            );
        }
    }
    logger.info(`Timelock delay: ${timelockDelay}s (contract min: ${contractMinDelay}s)`);

    // Classify the rollups
    const rollupCount = await rollupManagerContract.rollupCount();
    const fepRollups: { rollupID: number; rollupContract: string; initialized: boolean }[] = [];
    const pessimisticRollups: number[] = [];
    const stateTransitionRollups: number[] = [];
    const ecdsaRollups: number[] = [];
    for (let rollupID = 1; rollupID <= rollupCount; rollupID++) {
        const rollupData = await rollupManagerContract.rollupIDToRollupData(rollupID);
        const { rollupContract } = rollupData;
        if (rollupData.rollupVerifierType === VerifierType.StateTransition) {
            stateTransitionRollups.push(rollupID);
        } else if (rollupData.rollupVerifierType === VerifierType.Pessimistic) {
            pessimisticRollups.push(rollupID);
        } else {
            const aggchain = await ethers.getContractAt('AggchainFEP', rollupContract);
            if ((await aggchain.AGGCHAIN_TYPE()) === AGGCHAIN_TYPE_FEP) {
                // AggchainFEP v3.1.0 drops upgradeFromPreviousFEP, so only v3.0.0 proxies can be upgraded
                assert.equal(
                    await aggchain.version(),
                    PREVIOUS_VERSIONS.aggchainFEP,
                    `AggchainFEP rollup ${rollupID} is not ${PREVIOUS_VERSIONS.aggchainFEP}`,
                );
                // Either initialized as v3, or attached but not initialized yet (it can be initialized with v3.1.0)
                const initialized = await initializedVersion(rollupContract);
                assert(
                    initialized === FEP_V3_INITIALIZED_VERSION || initialized === 0n,
                    `AggchainFEP rollup ${rollupID} has initialized version ${initialized}, expected 3 or 0`,
                );
                if (initialized === 0n) logger.warn(`⚠️  AggchainFEP rollup ${rollupID} is not initialized`);
                fepRollups.push({ rollupID, rollupContract, initialized: initialized !== 0n });
            } else {
                ecdsaRollups.push(rollupID);
            }
        }
    }
    logger.info(
        `Rollups: ${rollupCount} (AggchainFEP: ${fepRollups.length}, AggchainECDSAMultisig: ${ecdsaRollups.length}, ` +
            `StateTransition: ${stateTransitionRollups.length}, Pessimistic: ${pessimisticRollups.length})`,
    );
    if (stateTransitionRollups.length > 0) {
        logger.warn(
            `⚠️  StateTransition rollups [${stateTransitionRollups.join(', ')}] can no longer sequence nor verify batches ` +
                'after AgglayerManager v2.0.0 (only rollback and initMigration)',
        );
    }
    if (pessimisticRollups.length > 0) {
        const message =
            `Pessimistic rollups [${pessimisticRollups.join(', ')}] can no longer be verified after AgglayerManager v2.0.0. ` +
            'Migrate them to ALGateway first, or set allowPessimisticRollups';
        if (!upgradeParameters.allowPessimisticRollups) throw new Error(message);
        logger.warn(`⚠️  ${message}`);
    }

    await checkStorageLayouts(managerConstructorArgs);
    logger.info('✓ Storage layouts are compatible');

    // Deploy the implementations
    const deployed: Record<string, string> = {};
    const deploy = async (contractName: string, args: any[]) => {
        const factory = await ethers.getContractFactory(contractName, deployer);
        const contract = await factory.deploy(...args);
        await contract.waitForDeployment();
        const address = await contract.getAddress();
        logger.info(`${contractName} implementation deployed at: ${address}`);
        return address;
    };

    deployed.rollupManagerImplementation = await deploy('AgglayerManager', managerConstructorArgs);
    deployed.bridgeImplementation = await deploy('AgglayerBridge', []);
    const aggchainArgs = [
        globalExitRootAddress,
        polAddress,
        bridgeAddress,
        rollupManagerAddress,
        aggLayerGatewayAddress,
    ];
    deployed.aggchainFEPImplementation = await deploy('AggchainFEP', aggchainArgs);
    deployed.aggchainECDSAMultisigImplementation = await deploy('AggchainECDSAMultisig', aggchainArgs);

    // Contracts deployed by the bridge implementation constructor
    const newBridge = (await ethers.getContractAt('AgglayerBridge', deployed.bridgeImplementation)) as any;
    deployed.wrappedTokenBridgeImplementation = await newBridge.getWrappedTokenBridgeImplementation();
    deployed.bridgeLib = await newBridge.bridgeLib();

    // Check the deployed versions
    const newManager = (await ethers.getContractAt('AgglayerManager', deployed.rollupManagerImplementation)) as any;
    assert.equal(await newManager.ROLLUP_MANAGER_VERSION(), TARGET_VERSIONS.rollupManager);
    assert.equal(await newBridge.version(), TARGET_VERSIONS.bridge);
    const newFEP = await ethers.getContractAt('AggchainFEP', deployed.aggchainFEPImplementation);
    assert.equal(await newFEP.version(), TARGET_VERSIONS.aggchainFEP);
    const newECDSA = await ethers.getContractAt('AggchainECDSAMultisig', deployed.aggchainECDSAMultisigImplementation);
    assert.equal(await newECDSA.version(), TARGET_VERSIONS.aggchainECDSAMultisig);

    // Verify on Etherscan
    let verification: Record<string, unknown> = {};
    if (!['hardhat', 'localhost'].includes(hre.network.name)) {
        verification = await verifyImplementations(
            implementationsToVerify(deployed, managerConstructorArgs, aggchainArgs),
        );
    }

    // Timelock operations
    const operations: { target: string; value: number; data: string }[] = [];
    const addOperation = (target: string, data: string) => {
        const operation = genTimelockOperation(target, 0, data, ethers.ZeroHash, salt);
        operations.push({ target: operation.target, value: operation.value, data: operation.data });
    };

    // 1. AgglayerManager and AgglayerBridge implementations
    addOperation(
        proxyAdminAddress,
        proxyAdmin.interface.encodeFunctionData('upgrade', [
            rollupManagerAddress,
            deployed.rollupManagerImplementation,
        ]),
    );
    addOperation(
        proxyAdminAddress,
        proxyAdmin.interface.encodeFunctionData('upgrade', [bridgeAddress, deployed.bridgeImplementation]),
    );

    // 2. New rollup types
    const rollupTypeCount = await rollupManagerContract.rollupTypeCount();
    const newRollupTypes = {
        aggchainFEP: rollupTypeCount + 1n,
        aggchainECDSAMultisig: rollupTypeCount + 2n,
    };
    const addRollupType = (implementation: string, description: string) =>
        addOperation(
            rollupManagerAddress,
            rollupManagerContract.interface.encodeFunctionData('addNewRollupType', [
                implementation,
                ethers.ZeroAddress, // verifier
                0, // forkID
                VerifierType.ALGateway,
                ethers.ZeroHash, // genesis
                description,
                ethers.ZeroHash, // programVKey
            ]),
        );
    addRollupType(deployed.aggchainFEPImplementation, `Type: AggchainFEP ${TARGET_VERSIONS.aggchainFEP}`);
    addRollupType(
        deployed.aggchainECDSAMultisigImplementation,
        `Type: AggchainECDSAMultisig ${TARGET_VERSIONS.aggchainECDSAMultisig} (SC v13)`,
    );

    // 3. AggchainFEP rollups to the new rollup type (storage unchanged, no initializer)
    for (const { rollupContract } of fepRollups) {
        addOperation(
            rollupManagerAddress,
            rollupManagerContract.interface.encodeFunctionData('updateRollup', [
                rollupContract,
                newRollupTypes.aggchainFEP,
                '0x',
            ]),
        );
    }

    const targets = operations.map((o) => o.target);
    const values = operations.map((o) => o.value);
    const datas = operations.map((o) => o.data);
    const scheduleData = timelockContract.interface.encodeFunctionData('scheduleBatch', [
        targets,
        values,
        datas,
        ethers.ZeroHash,
        salt,
        timelockDelay,
    ]);
    const executeData = timelockContract.interface.encodeFunctionData('executeBatch', [
        targets,
        values,
        datas,
        ethers.ZeroHash,
        salt,
    ]);
    const operationBatch = genTimelockBatchOperation(targets, values, datas, ethers.ZeroHash, salt);

    const output: any = {
        scheduleData,
        executeData,
        timelockBatchID: operationBatch.id,
        timelockContractAddress: timelockAddress,
        implementationDeployBlockNumber: await ethers.provider.getBlockNumber(),
        inputs: {
            rollupManagerAddress,
            bridgeAddress,
            globalExitRootAddress,
            aggLayerGatewayAddress,
            proxyAdminAddress,
            timelockDelay: Number(timelockDelay),
            salt,
        },
        previousImplementations: {
            rollupManager: await readImplementation(rollupManagerAddress),
            bridge: await readImplementation(bridgeAddress),
        },
        deployedContracts: deployed,
        newRollupTypes: {
            aggchainFEP: Number(newRollupTypes.aggchainFEP),
            aggchainECDSAMultisig: Number(newRollupTypes.aggchainECDSAMultisig),
        },
        upgradedFEPRollups: fepRollups,
        stateTransitionRollups,
        pessimisticRollups,
        verification,
    };

    try {
        output.decodedScheduleData = await decodeScheduleBatchData(scheduleData, [proxyAdmin, rollupManagerContract]);
    } catch (error: any) {
        logger.warn(`⚠️  Could not decode schedule data: ${error.message}`);
    }
    return output;
}

async function main() {
    const parameters = JSON.parse(fs.readFileSync(path.join(__dirname, 'upgrade_parameters.json'), 'utf8'));
    const output = await upgradeV13(parameters);
    const pathOutputJson = path.join(__dirname, 'upgrade_output.json');
    fs.writeFileSync(pathOutputJson, `${JSON.stringify(output, null, 2)}\n`);
    logger.info(`Output saved to: ${pathOutputJson}`);
}

if (require.main === module) {
    main().catch((e) => {
        logger.error(e);
        process.exit(1);
    });
}
