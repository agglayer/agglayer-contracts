/* eslint-disable no-await-in-loop, no-restricted-syntax, @typescript-eslint/no-unused-expressions */
import { expect } from 'chai';
import path = require('path');
import fs = require('fs');
import * as dotenv from 'dotenv';
import { ethers } from 'hardhat';
import { reset, setBalance, time, impersonateAccount, takeSnapshot } from '@nomicfoundation/hardhat-network-helpers';
import { logger } from '../../../src/logger';
import { upgradeV13, readImplementation, TARGET_VERSIONS, VerifierType } from '../upgradeV13';
import { checkBeforeExecute } from '../checkBeforeExecute';

dotenv.config({ path: path.resolve(__dirname, '../../../.env') });

/*
 * Shadow fork test of the SC v13 L1 upgrade.
 * Configure upgrade/upgradeV13/upgrade_parameters.json (rollupManagerAddress + forkParams.rpc / forkParams.blockNumber)
 * and run: npx hardhat test upgrade/upgradeV13/test/shadowForkUpgradeV13.test.ts
 */
const parametersPath = path.join(__dirname, '../upgrade_parameters.json');
const describeFork = fs.existsSync(parametersPath) ? describe : describe.skip;

describeFork('Shadow fork: SC v13 L1 upgrade', function () {
    this.timeout(0);

    it('should deploy the implementations, schedule and execute the batch, and keep the state', async () => {
        const parameters = JSON.parse(fs.readFileSync(parametersPath, 'utf8'));
        const rpc = parameters.forkParams?.rpc || process.env.FORK_RPC;
        const blockNumber = parameters.forkParams?.blockNumber;
        if (!rpc) throw new Error('Set forkParams.rpc or FORK_RPC');
        await reset(rpc, blockNumber);
        logger.info(`Shadow fork at block ${blockNumber ?? 'latest'}`);

        const rollupManager = (await ethers.getContractAt('AgglayerManager', parameters.rollupManagerAddress)) as any;
        const bridgeAddress = await rollupManager.bridgeAddress();
        const bridge = (await ethers.getContractAt('AgglayerBridge', bridgeAddress)) as any;

        // State before the upgrade
        const rollupCount = await rollupManager.rollupCount();
        const rollupTypeCount = await rollupManager.rollupTypeCount();
        const rollupDataBefore: any[] = [];
        for (let i = 1n; i <= rollupCount; i++) rollupDataBefore.push(await rollupManager.rollupIDToRollupData(i));
        const rollupTypesBefore: any[] = [];
        for (let i = 1n; i <= rollupTypeCount; i++) rollupTypesBefore.push(await rollupManager.rollupTypeMap(i));
        const managerBefore = {
            pol: await rollupManager.pol(),
            bridgeAddress,
            ger: await rollupManager.globalExitRootManager(),
            gateway: await rollupManager.aggLayerGateway(),
            isEmergencyState: await rollupManager.isEmergencyState(),
            lastDeactivatedEmergencyStateTimestamp: await rollupManager.lastDeactivatedEmergencyStateTimestamp(),
            lastAggregationTimestamp: await rollupManager.lastAggregationTimestamp(),
            rollupExitRoot: await rollupManager.getRollupExitRoot(),
        };
        const bridgeBefore = {
            networkID: await bridge.networkID(),
            depositCount: await bridge.depositCount(),
            root: await bridge.getRoot(),
            lastUpdatedDepositCount: await bridge.lastUpdatedDepositCount(),
            globalExitRootManager: await bridge.globalExitRootManager(),
            polygonRollupManager: await bridge.polygonRollupManager(),
            gasTokenAddress: await bridge.gasTokenAddress(),
            gasTokenNetwork: await bridge.gasTokenNetwork(),
            WETHToken: await bridge.WETHToken(),
            proxiedTokensManager: await bridge.getProxiedTokensManager(),
            isEmergencyState: await bridge.isEmergencyState(),
            claimedBitMap0: await bridge.claimedBitMap(0),
            balance: await ethers.provider.getBalance(bridgeAddress),
        };
        const fepFields = [
            'aggchainManager',
            'admin',
            'trustedSequencer',
            'trustedSequencerURL',
            'selectedOpSuccinctConfigName',
            'latestOutputIndex',
            'optimisticMode',
            'threshold',
            'aggchainMultisigHash',
            'useDefaultVkeys',
            'useDefaultSigners',
            'getAggchainSigners',
            'startingBlockNumber',
            'submissionInterval',
            'l2BlockTime',
            'networkName',
            'gasTokenAddress',
        ];
        const readFEP = async (address: string) => {
            const fep = (await ethers.getContractAt('AggchainFEP', address)) as any;
            const values: Record<string, any> = {};
            for (const field of fepFields) values[field] = await fep[field]();
            values.opSuccinctConfig = await fep.opSuccinctConfigs(values.selectedOpSuccinctConfigName);
            values.latestOutput = await fep.getL2Output(values.latestOutputIndex);
            return values;
        };

        // 1. Deploy the implementations and build the batch on the fork
        const output = await upgradeV13(parameters);
        logger.info(`Batch with ${output.decodedScheduleData?.targets?.length ?? '?'} operations`);
        const fepRollupsBefore: Record<string, any> = {};
        for (const { rollupContract, initialized } of output.upgradedFEPRollups) {
            if (initialized) fepRollupsBefore[rollupContract] = await readFEP(rollupContract);
        }

        // 2. Schedule and execute through the real timelock
        const timelockAddress = output.timelockContractAddress;
        const timelock = (await ethers.getContractAt('AgglayerTimelock', timelockAddress)) as any;
        const [operator] = await ethers.getSigners();
        await impersonateAccount(timelockAddress);
        await setBalance(timelockAddress, ethers.parseEther('10'));
        const timelockSigner = await ethers.getSigner(timelockAddress);
        await timelock.connect(timelockSigner).grantRole(ethers.id('PROPOSER_ROLE'), operator.address);
        await timelock.connect(timelockSigner).grantRole(ethers.id('EXECUTOR_ROLE'), operator.address);

        await (await operator.sendTransaction({ to: timelockAddress, data: output.scheduleData })).wait();
        expect(await timelock.isOperationPending(output.timelockBatchID)).to.be.true;
        // Executing before the delay must revert
        await expect(operator.sendTransaction({ to: timelockAddress, data: output.executeData })).to.be.reverted;
        // The pre-execution check passes, with a warning while the delay has not elapsed
        let check = await checkBeforeExecute(output);
        expect(check.errors).to.deep.equal([]);
        expect(check.warnings.length).to.equal(1);
        await time.increase(output.inputs.timelockDelay);
        check = await checkBeforeExecute(output);
        expect(check.errors).to.deep.equal([]);
        expect(check.warnings).to.deep.equal([]);

        // The check fails if another rollup type is added before the batch (predicted IDs shift)
        const addRollupTypeData = rollupManager.interface.encodeFunctionData('addNewRollupType', [
            output.deployedContracts.aggchainECDSAMultisigImplementation,
            ethers.ZeroAddress,
            0,
            VerifierType.ALGateway,
            ethers.ZeroHash,
            'unexpected rollup type',
            ethers.ZeroHash,
        ]);
        let snapshot = await takeSnapshot();
        await timelockSigner.sendTransaction({ to: parameters.rollupManagerAddress, data: addRollupTypeData });
        check = await checkBeforeExecute(output);
        expect(check.errors.length).to.equal(1);
        expect(check.errors[0]).to.include('rollupTypeCount is');
        await snapshot.restore();

        // The check fails if another pending timelock operation adds a rollup type
        snapshot = await takeSnapshot();
        await timelock
            .connect(operator)
            .schedule(
                parameters.rollupManagerAddress,
                0,
                addRollupTypeData,
                ethers.ZeroHash,
                ethers.id('other operation'),
                await timelock.getMinDelay(),
            );
        check = await checkBeforeExecute(output);
        expect(check.errors.length).to.equal(1);
        expect(check.errors[0]).to.include('calls addNewRollupType');
        await snapshot.restore();

        // The check fails if the bridge implementation points to a wrapped token implementation it did not create
        snapshot = await takeSnapshot();
        const bridgeImplementationCode = await ethers.provider.getCode(output.deployedContracts.bridgeImplementation);
        const wrappedTokenWord = output.deployedContracts.wrappedTokenBridgeImplementation.toLowerCase().slice(2);
        const fakeWrappedToken = await (await ethers.getContractFactory('TokenWrappedBridgeUpgradeable')).deploy();
        await ethers.provider.send('hardhat_setCode', [
            output.deployedContracts.bridgeImplementation,
            bridgeImplementationCode.replace(
                wrappedTokenWord,
                (fakeWrappedToken.target as string).toLowerCase().slice(2),
            ),
        ]);
        check = await checkBeforeExecute(output);
        expect(check.errors.length).to.equal(1);
        expect(check.errors[0]).to.include('wrappedTokenBridgeImplementation is');
        await snapshot.restore();

        const receipt = await (
            await operator.sendTransaction({ to: timelockAddress, data: output.executeData })
        ).wait();
        expect(await timelock.isOperationDone(output.timelockBatchID)).to.be.true;
        logger.info(`✓ Batch executed, gas used: ${receipt?.gasUsed}`);

        // 3. Implementations and versions
        const deployed = output.deployedContracts;
        expect(await readImplementation(parameters.rollupManagerAddress)).to.equal(
            deployed.rollupManagerImplementation,
        );
        expect(await readImplementation(bridgeAddress)).to.equal(deployed.bridgeImplementation);
        expect(await rollupManager.ROLLUP_MANAGER_VERSION()).to.equal(TARGET_VERSIONS.rollupManager);
        expect(await bridge.version()).to.equal(TARGET_VERSIONS.bridge);

        // 4. AgglayerManager state
        expect(await rollupManager.pol()).to.equal(managerBefore.pol);
        expect(await rollupManager.bridgeAddress()).to.equal(managerBefore.bridgeAddress);
        expect(await rollupManager.globalExitRootManager()).to.equal(managerBefore.ger);
        expect(await rollupManager.aggLayerGateway()).to.equal(managerBefore.gateway);
        expect(await rollupManager.isEmergencyState()).to.equal(managerBefore.isEmergencyState);
        expect(await rollupManager.lastDeactivatedEmergencyStateTimestamp()).to.equal(
            managerBefore.lastDeactivatedEmergencyStateTimestamp,
        );
        expect(await rollupManager.lastAggregationTimestamp()).to.equal(managerBefore.lastAggregationTimestamp);
        expect(await rollupManager.getRollupExitRoot()).to.equal(managerBefore.rollupExitRoot);
        expect(await rollupManager.rollupCount()).to.equal(rollupCount);
        expect(await rollupManager.rollupTypeCount()).to.equal(rollupTypeCount + 2n);
        expect(await rollupManager.hasRole(ethers.ZeroHash, timelockAddress)).to.be.true;

        const upgradedFEP = new Set(output.upgradedFEPRollups.map((r: any) => r.rollupContract));
        for (let i = 1n; i <= rollupCount; i++) {
            const before = rollupDataBefore[Number(i - 1n)];
            const after = await rollupManager.rollupIDToRollupData(i);
            if (upgradedFEP.has(before.rollupContract)) {
                // only the rollup type changes
                expect(after.rollupTypeID).to.equal(BigInt(output.newRollupTypes.aggchainFEP));
                expect({ ...after.toObject(), rollupTypeID: 0n }).to.deep.equal({
                    ...before.toObject(),
                    rollupTypeID: 0n,
                });
            } else {
                expect(after.toObject()).to.deep.equal(before.toObject());
            }
            expect(await rollupManager.getLastVerifiedBatch(i)).to.equal(before.lastVerifiedBatch);
        }
        for (let i = 1n; i <= rollupTypeCount; i++) {
            expect((await rollupManager.rollupTypeMap(i)).toObject()).to.deep.equal(
                rollupTypesBefore[Number(i - 1n)].toObject(),
            );
        }
        const fepType = await rollupManager.rollupTypeMap(output.newRollupTypes.aggchainFEP);
        expect(fepType.consensusImplementation).to.equal(deployed.aggchainFEPImplementation);
        expect(fepType.rollupVerifierType).to.equal(VerifierType.ALGateway);
        expect(fepType.obsolete).to.be.false;
        const ecdsaType = await rollupManager.rollupTypeMap(output.newRollupTypes.aggchainECDSAMultisig);
        expect(ecdsaType.consensusImplementation).to.equal(deployed.aggchainECDSAMultisigImplementation);
        expect(ecdsaType.rollupVerifierType).to.equal(VerifierType.ALGateway);
        logger.info('✓ AgglayerManager state preserved, new rollup types added');

        // 5. AgglayerBridge state
        expect(await bridge.networkID()).to.equal(bridgeBefore.networkID);
        expect(await bridge.depositCount()).to.equal(bridgeBefore.depositCount);
        expect(await bridge.getRoot()).to.equal(bridgeBefore.root);
        expect(await bridge.lastUpdatedDepositCount()).to.equal(bridgeBefore.lastUpdatedDepositCount);
        expect(await bridge.globalExitRootManager()).to.equal(bridgeBefore.globalExitRootManager);
        expect(await bridge.polygonRollupManager()).to.equal(bridgeBefore.polygonRollupManager);
        expect(await bridge.gasTokenAddress()).to.equal(bridgeBefore.gasTokenAddress);
        expect(await bridge.gasTokenNetwork()).to.equal(bridgeBefore.gasTokenNetwork);
        expect(await bridge.WETHToken()).to.equal(bridgeBefore.WETHToken);
        expect(await bridge.getProxiedTokensManager()).to.equal(bridgeBefore.proxiedTokensManager);
        expect(await bridge.isEmergencyState()).to.equal(bridgeBefore.isEmergencyState);
        expect(await bridge.claimedBitMap(0)).to.equal(bridgeBefore.claimedBitMap0);
        expect(await ethers.provider.getBalance(bridgeAddress)).to.equal(bridgeBefore.balance);
        expect(await bridge.getWrappedTokenBridgeImplementation()).to.equal(deployed.wrappedTokenBridgeImplementation);
        expect(await bridge.bridgeLib()).to.equal(deployed.bridgeLib);
        logger.info('✓ AgglayerBridge state preserved');

        // 6. AggchainFEP rollups
        for (const { rollupID, rollupContract, initialized } of output.upgradedFEPRollups) {
            const fep = (await ethers.getContractAt('AggchainFEP', rollupContract)) as any;
            expect(await fep.version()).to.equal(TARGET_VERSIONS.aggchainFEP);
            expect(await readImplementation(rollupContract)).to.equal(deployed.aggchainFEPImplementation);
            if (initialized) expect(await readFEP(rollupContract)).to.deep.equal(fepRollupsBefore[rollupContract]);
            else expect(await ethers.provider.getStorage(rollupContract, 0)).to.equal(ethers.ZeroHash);
            logger.info(`✓ AggchainFEP rollup ${rollupID} upgraded to ${TARGET_VERSIONS.aggchainFEP}, state preserved`);
        }

        // 7. The upgraded bridge and GER keep working: bridge ETH from L1
        const amount = ethers.parseEther('1');
        const ger = (await ethers.getContractAt('AgglayerGER', managerBefore.ger)) as any;
        const l1InfoRootBefore = await ger.getRoot();
        await bridge.connect(operator).bridgeAsset(1, operator.address, amount, ethers.ZeroAddress, true, '0x', {
            value: amount,
        });
        expect(await bridge.depositCount()).to.equal(bridgeBefore.depositCount + 1n);
        expect(await bridge.lastUpdatedDepositCount()).to.equal(bridgeBefore.depositCount + 1n);
        expect(await ger.lastMainnetExitRoot()).to.equal(await bridge.getRoot());
        expect(await ger.getRoot()).to.not.equal(l1InfoRootBefore);
        logger.info('✓ bridgeAsset works after the upgrade and updates the GER');
    });
});
