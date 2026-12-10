/* eslint-disable no-await-in-loop, no-restricted-syntax */
import path = require('path');
import fs = require('fs');
import * as dotenv from 'dotenv';
import { artifacts, ethers } from 'hardhat';
import { logger } from '../../src/logger';
import { checkBridgeConstructorDeployments, matchesRuntimeBytecode } from '../bridgeUpgradeUtils';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

// Default lookback for pending timelock operations, in blocks before the implementations deployment (~30 days at 12s)
const DEFAULT_SCAN_LOOKBACK_BLOCKS = 216000;
const SCAN_CHUNK_BLOCKS = 10000;
const BRIDGE_CONTRACT = 'contracts/AgglayerBridge.sol:AgglayerBridge';

export interface CheckBeforeExecuteOptions {
    // First block scanned for pending timelock operations. Defaults to the deployment block minus ~30 days
    scanFromBlock?: number;
}

export interface CheckBeforeExecuteResult {
    errors: string[];
    warnings: string[];
}

/**
 * Re-check, right before `executeBatch`, that the rollup type IDs predicted by upgradeV13.ts are still valid.
 * The batch adds the AggchainFEP and AggchainECDSAMultisig rollup types at `rollupTypeCount + 1` / `+ 2` (read when the
 * script ran) and calls `updateRollup(rollup, rollupTypeCount + 1, 0x)` for every AggchainFEP rollup. If any other
 * `addNewRollupType` executes before the batch, the IDs shift and the AggchainFEP rollups would be upgraded to a wrong
 * rollup type. Checks:
 * - the batch in the output matches its timelock batch ID and is pending (not executed, not cancelled)
 * - the batch adds the deployed implementations and updates the rollups to the predicted AggchainFEP rollup type
 * - the onchain `rollupTypeCount` is still the one the predicted IDs were computed from
 * - no other pending timelock operation calls `addNewRollupType`
 * - the bridge implementation the batch upgrades to carries the AgglayerBridge Hardhat runtime, and its immutables
 *   point to the TokenWrappedBridgeUpgradeable and BridgeLib it created, with the runtime of the same build-info
 * @param output upgrade_output.json written by upgradeV13.ts
 * @param options scan options
 */
export async function checkBeforeExecute(
    output: any,
    options: CheckBeforeExecuteOptions = {},
): Promise<CheckBeforeExecuteResult> {
    const errors: string[] = [];
    const warnings: string[] = [];

    const rollupManagerAddress = ethers.getAddress(output.inputs.rollupManagerAddress);
    const rollupManager = (await ethers.getContractAt('AgglayerManager', rollupManagerAddress)) as any;
    const timelock = (await ethers.getContractAt('AgglayerTimelock', output.timelockContractAddress)) as any;
    const expectedFEPType = BigInt(output.newRollupTypes.aggchainFEP);
    const expectedECDSAType = BigInt(output.newRollupTypes.aggchainECDSAMultisig);
    const addNewRollupTypeSelector = rollupManager.interface.getFunction('addNewRollupType').selector;

    // 1. The batch in the output matches its ID and is pending
    const [targets, values, datas, predecessor, salt] = timelock.interface.decodeFunctionData(
        'executeBatch',
        output.executeData,
    );
    const batchID = await timelock.hashOperationBatch([...targets], [...values], [...datas], predecessor, salt);
    if (batchID !== output.timelockBatchID) {
        errors.push(`executeData hashes to ${batchID}, output timelockBatchID is ${output.timelockBatchID}`);
    }
    if (await timelock.isOperationDone(batchID)) {
        errors.push(`Batch ${batchID} is already executed`);
    } else if (!(await timelock.isOperationPending(batchID))) {
        errors.push(`Batch ${batchID} is not scheduled (or was cancelled)`);
    } else if (!(await timelock.isOperationReady(batchID))) {
        warnings.push(`Batch ${batchID} is scheduled but the delay has not elapsed yet: re-run right before executing`);
    }

    // 2. The batch adds the deployed implementations and updates the rollups to the predicted rollup type
    const addedImplementations: string[] = [];
    let updatedRollups = 0;
    for (let i = 0; i < targets.length; i++) {
        if (ethers.getAddress(targets[i]) === rollupManagerAddress) {
            const call = rollupManager.interface.parseTransaction({ data: datas[i] });
            if (call?.name === 'addNewRollupType') {
                addedImplementations.push(ethers.getAddress(call.args[0]));
            } else if (call?.name === 'updateRollup') {
                updatedRollups += 1;
                if (BigInt(call.args[1]) !== expectedFEPType) {
                    errors.push(
                        `Operation ${i} updates ${call.args[0]} to rollup type ${call.args[1]}, expected ${expectedFEPType}`,
                    );
                }
            }
        }
    }
    const expectedImplementations = [
        ethers.getAddress(output.deployedContracts.aggchainFEPImplementation),
        ethers.getAddress(output.deployedContracts.aggchainECDSAMultisigImplementation),
    ];
    if (JSON.stringify(addedImplementations) !== JSON.stringify(expectedImplementations)) {
        errors.push(
            `Batch adds rollup types [${addedImplementations.join(', ')}], expected [${expectedImplementations.join(', ')}]`,
        );
    }
    if (expectedECDSAType !== expectedFEPType + 1n) {
        errors.push(`Output rollup types are not consecutive: FEP ${expectedFEPType}, ECDSA ${expectedECDSAType}`);
    }
    if (updatedRollups !== output.upgradedFEPRollups.length) {
        errors.push(`Batch updates ${updatedRollups} rollups, output lists ${output.upgradedFEPRollups.length}`);
    }

    // 3. The predicted IDs are still valid onchain
    const rollupTypeCount = BigInt(await rollupManager.rollupTypeCount());
    if (rollupTypeCount !== expectedFEPType - 1n) {
        errors.push(
            `rollupTypeCount is ${rollupTypeCount}, the batch expects ${expectedFEPType - 1n}: ` +
                `the AggchainFEP rollups would be updated to rollup type ${expectedFEPType}, which would not be the ` +
                `AggchainFEP type added by the batch. Do NOT execute: cancel the batch and run upgradeV13.ts again`,
        );
    }

    // 4. No other pending timelock operation adds a rollup type
    const latestBlock = await ethers.provider.getBlockNumber();
    const fromBlock = Math.max(
        0,
        options.scanFromBlock ?? Number(output.implementationDeployBlockNumber) - DEFAULT_SCAN_LOOKBACK_BLOCKS,
    );
    const scheduledFilter = timelock.filters.CallScheduled();
    const otherOperations = new Map<string, { target: string; data: string }[]>();
    for (let start = fromBlock; start <= latestBlock; start += SCAN_CHUNK_BLOCKS) {
        const end = Math.min(start + SCAN_CHUNK_BLOCKS - 1, latestBlock);
        const events = await timelock.queryFilter(scheduledFilter, start, end);
        for (const event of events) {
            const { id, target, data } = event.args;
            if (id !== batchID) {
                if (!otherOperations.has(id)) otherOperations.set(id, []);
                otherOperations.get(id)!.push({ target, data });
            }
        }
    }
    for (const [id, calls] of otherOperations) {
        const addsRollupType = calls.some(
            (c) => ethers.getAddress(c.target) === rollupManagerAddress && c.data.startsWith(addNewRollupTypeSelector),
        );
        if (addsRollupType && (await timelock.isOperationPending(id))) {
            errors.push(
                `Timelock operation ${id} is pending and calls addNewRollupType: if it executes before the batch, the ` +
                    `predicted rollup type IDs shift. Cancel it or execute the batch first`,
            );
        }
    }
    logger.info(
        `Scanned timelock operations from block ${fromBlock} to ${latestBlock}: ${otherOperations.size} others`,
    );

    // 5. The bridge implementation and the contracts its constructor deployed
    const proxyAdminInterface = new ethers.Interface(['function upgrade(address proxy, address implementation)']);
    const bridgeAddress = ethers.getAddress(output.inputs.bridgeAddress);
    const proxyAdminAddress = ethers.getAddress(output.inputs.proxyAdminAddress);
    const bridgeUpgrades: string[] = [];
    for (let i = 0; i < targets.length; i++) {
        if (ethers.getAddress(targets[i]) === proxyAdminAddress) {
            const call = proxyAdminInterface.parseTransaction({ data: datas[i] });
            if (call?.name === 'upgrade' && ethers.getAddress(call.args[0]) === bridgeAddress) {
                bridgeUpgrades.push(ethers.getAddress(call.args[1]));
            }
        }
    }
    const bridgeImplementation = ethers.getAddress(output.deployedContracts.bridgeImplementation);
    if (bridgeUpgrades.length !== 1 || bridgeUpgrades[0] !== bridgeImplementation) {
        errors.push(`Batch upgrades the bridge to [${bridgeUpgrades.join(', ')}], expected [${bridgeImplementation}]`);
    }
    const buildInfo = await artifacts.getBuildInfo(BRIDGE_CONTRACT);
    if (!buildInfo) {
        errors.push('Compile AgglayerBridge with Hardhat first');
    } else {
        const [sourceName, contractName] = BRIDGE_CONTRACT.split(':');
        const template = (buildInfo.output.contracts[sourceName][contractName] as any).evm.deployedBytecode;
        const code = await ethers.provider.getCode(bridgeImplementation);
        if (!matchesRuntimeBytecode(code, template)) {
            errors.push(`Bridge implementation ${bridgeImplementation} bytecode does not match the Hardhat artifact`);
        } else {
            try {
                const deployed = await checkBridgeConstructorDeployments(
                    bridgeImplementation,
                    code,
                    template,
                    buildInfo,
                );
                for (const name of ['wrappedTokenBridgeImplementation', 'bridgeLib'] as const) {
                    if (ethers.getAddress(output.deployedContracts[name]) !== deployed[name]) {
                        errors.push(
                            `Output ${name} is ${output.deployedContracts[name]}, the bridge uses ${deployed[name]}`,
                        );
                    }
                }
            } catch (e: any) {
                errors.push(`Bridge implementation ${bridgeImplementation}: ${e.message}`);
            }
        }
    }

    return { errors, warnings };
}

async function main() {
    const outputPath = process.env.UPGRADE_OUTPUT_PATH || path.join(__dirname, 'upgrade_output.json');
    const output = JSON.parse(fs.readFileSync(outputPath, 'utf8'));
    const scanFromBlock = process.env.SCAN_FROM_BLOCK ? Number(process.env.SCAN_FROM_BLOCK) : undefined;
    const { errors, warnings } = await checkBeforeExecute(output, { scanFromBlock });
    for (const warning of warnings) logger.warn(`⚠️  ${warning}`);
    if (errors.length > 0) {
        for (const error of errors) logger.error(`❌ ${error}`);
        process.exit(1);
    }
    logger.info(
        `✓ Rollup type IDs still valid: AggchainFEP ${output.newRollupTypes.aggchainFEP}, ` +
            `AggchainECDSAMultisig ${output.newRollupTypes.aggchainECDSAMultisig}`,
    );
}

if (require.main === module) {
    main().catch((e) => {
        logger.error(e);
        process.exit(1);
    });
}
