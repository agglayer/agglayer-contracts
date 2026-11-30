import { expect } from 'chai';
import { ethers } from 'hardhat';
import fs from 'fs';
import { main as deployOutpostChain } from './deployOutpostChain';

describe('deployOutpostChain tool', () => {
    const rollupID = 1001;
    const outputPaths: string[] = [];

    after(() => {
        outputPaths.forEach((outputPath) => fs.rmSync(outputPath, { force: true }));
    });

    async function buildParams(useAggOracleCommittee: boolean) {
        const [, timelockAdmin, bridgeManager, pauser, unpauser, gerUpdater, gerRemover, owner, proposer, v1, v2] =
            await ethers.getSigners();
        return {
            network: {
                chainID: 1001,
                rollupID,
                networkName: 'OutpostChain',
                tokenName: 'outpostETH',
                tokenSymbol: 'OETH',
                tokenDecimals: 18,
            },
            timelock: {
                timelockDelay: 3600,
                timelockAdminAddress: timelockAdmin.address,
            },
            bridge: {
                bridgeManager: bridgeManager.address,
                emergencyBridgePauser: pauser.address,
                emergencyBridgeUnpauser: unpauser.address,
            },
            globalExitRoot: {
                globalExitRootUpdater: useAggOracleCommittee ? ethers.ZeroAddress : gerUpdater.address,
                globalExitRootRemover: gerRemover.address,
            },
            aggOracleCommittee: {
                useAggOracleCommittee,
                aggOracleOwner: owner.address,
                aggOracleProposer: proposer.address,
                aggOracleValidators: [
                    { addr: v1.address, url: 'https://validator1.example.com' },
                    { addr: v2.address, url: '' },
                ],
                aggOracleThreshold: 1,
            },
        };
    }

    async function deployAndCheck(params: any) {
        const { output, outputPath } = await deployOutpostChain(params);
        outputPaths.push(outputPath);

        // every built-in verification of the tool must pass
        const failed = output.verificationResults.filter((r: any) => !r.success);
        expect(failed, JSON.stringify(failed)).to.have.lengthOf(0);
        expect(fs.existsSync(outputPath)).to.be.equal(true);

        const { contracts } = output;
        const timelock = await ethers.getContractAt(
            '@openzeppelin/contracts/governance/TimelockController.sol:TimelockController',
            contracts.timelockAddress,
        );
        expect(await timelock.getMinDelay()).to.be.equal(params.timelock.timelockDelay);

        const proxyAdmin = await ethers.getContractAt(
            '@openzeppelin/contracts/proxy/transparent/ProxyAdmin.sol:ProxyAdmin',
            contracts.proxyAdminAddress,
        );
        expect(await proxyAdmin.owner()).to.be.equal(contracts.timelockAddress);

        const bridge = await ethers.getContractAt('AgglayerBridgeL2', contracts.bridgeL2SovereignChainAddress);
        expect(await bridge.networkID()).to.be.equal(rollupID);
        expect(await bridge.globalExitRootManager()).to.be.equal(
            contracts.globalExitRootManagerL2SovereignChainAddress,
        );
        expect(await bridge.bridgeManager()).to.be.equal(params.bridge.bridgeManager);
        expect(await bridge.WETHToken()).to.be.equal(contracts.WETH);

        const ger = await ethers.getContractAt('AgglayerGERL2', contracts.globalExitRootManagerL2SovereignChainAddress);
        expect(await ger.bridgeAddress()).to.be.equal(contracts.bridgeL2SovereignChainAddress);
        expect(await ger.globalExitRootRemover()).to.be.equal(params.globalExitRoot.globalExitRootRemover);

        return { output, ger };
    }

    it('deploys an outpost chain with an EOA as globalExitRootUpdater', async () => {
        const params = await buildParams(false);
        const { output, ger } = await deployAndCheck(params);

        expect(output.contracts.aggOracleCommitteeAddress).to.be.equal(undefined);
        expect(await ger.globalExitRootUpdater()).to.be.equal(params.globalExitRoot.globalExitRootUpdater);
    });

    it('deploys an outpost chain with the AggOracleCommittee as globalExitRootUpdater', async () => {
        const params = await buildParams(true);
        const { output, ger } = await deployAndCheck(params);

        const committeeAddress = output.contracts.aggOracleCommitteeAddress;
        expect(committeeAddress).to.not.be.equal(undefined);
        expect(await ger.globalExitRootUpdater()).to.be.equal(committeeAddress);
        expect(output.configuration.globalExitRootUpdater).to.be.equal(committeeAddress);
    });

    it('rejects invalid deployment parameters', async () => {
        const params = await buildParams(true);
        // the globalExitRootUpdater can not be set when the AggOracleCommittee is used
        params.globalExitRoot.globalExitRootUpdater = params.bridge.bridgeManager;
        await expect(deployOutpostChain(params)).to.be.rejectedWith(
            'globalExitRootUpdater should not be set when using AggOracleCommittee',
        );
    });
});
