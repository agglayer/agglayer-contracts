import { expect } from 'chai';
import { ethers } from 'hardhat';
import fs from 'fs';
import path from 'path';
import { AgglayerManager, AgglayerGER, AgglayerBridge, AggchainFEP, AgglayerGateway } from '../typechain-types';
import {
    DEFAULT_ADMIN_ROLE,
    AGGCHAIN_DEFAULT_VKEY_ROLE,
    AL_ADD_PP_ROUTE_ROLE,
    AL_FREEZE_PP_ROUTE_ROLE,
    AL_MULTISIG_ROLE,
} from '../src/constants';

const deployOutput = JSON.parse(fs.readFileSync(path.join(__dirname, './deploymentOutput/deploy_output.json'), 'utf8'));
const {
    polygonRollupManagerAddress,
    polygonZkEVMBridgeAddress,
    polygonZkEVMGlobalExitRootAddress,
    polTokenAddress,
    aggLayerGatewayAddress,
    admin,
} = deployOutput;
const createRollupOutput = JSON.parse(
    fs.readFileSync(path.join(__dirname, './deploymentOutput/create_rollup_output.json'), 'utf8'),
);
const { rollupAddress } = createRollupOutput;

describe('Docker build tests Contract', () => {
    it('should check the sovereign genesis (5_createSovereignGenesis)', async () => {
        const genesisSovereign = JSON.parse(
            fs.readFileSync(path.join(__dirname, './deploymentOutput/genesis_sovereign.json'), 'utf8'),
        );
        const createGenesisOutput = JSON.parse(
            fs.readFileSync(path.join(__dirname, './deploymentOutput/create_genesis_output.json'), 'utf8'),
        );
        expect(createGenesisOutput.rollupManagerAddress).to.equal(polygonRollupManagerAddress);
        expect(createGenesisOutput.RollupManagerInfo.rollupData.rollupID).to.equal(Number(createRollupOutput.rollupID));
        expect(createGenesisOutput.chainID).to.equal(1001);
        // the L2 bridge proxy keeps the L1 bridge address and holds ETH
        const bridgeProxy = genesisSovereign.genesis.find((obj: any) => obj.contractName === 'AgglayerBridgeL2 proxy');
        expect(bridgeProxy.address).to.equal(polygonZkEVMBridgeAddress);
        expect(BigInt(bridgeProxy.balance)).to.be.greaterThan(0n);
        // gas token chain without sovereign WETH: WETH is deployed
        expect(genesisSovereign.genesis.find((obj: any) => obj.contractName === 'WETH proxy')).to.not.equal(undefined);
    });

    it('should check AggchainFEP', async () => {
        const AggchainFEPFactory = await ethers.getContractFactory('AggchainFEP');
        const AggchainFEPContract = AggchainFEPFactory.attach(rollupAddress) as AggchainFEP;
        expect(AggchainFEPContract.target).to.equal(rollupAddress);
        expect(await AggchainFEPContract.globalExitRootManager()).to.equal(polygonZkEVMGlobalExitRootAddress);
        expect(await AggchainFEPContract.pol()).to.equal(polTokenAddress);
        expect(await AggchainFEPContract.bridgeAddress()).to.equal(polygonZkEVMBridgeAddress);
        expect(await AggchainFEPContract.rollupManager()).to.equal(polygonRollupManagerAddress);
        const adminContract = await AggchainFEPContract.admin();
        // If admin is not zero address, means the contract is already initialized
        expect(adminContract).to.not.equal(ethers.ZeroAddress);
    });

    it('should check RollupManager', async () => {
        const PolygonRollupManagerFactory = await ethers.getContractFactory('AgglayerManager');
        const rollupManagerContract = PolygonRollupManagerFactory.attach(
            polygonRollupManagerAddress,
        ) as AgglayerManager;
        expect(rollupManagerContract.target).to.equal(polygonRollupManagerAddress);
        expect(await rollupManagerContract.bridgeAddress()).to.equal(polygonZkEVMBridgeAddress);
        expect(await rollupManagerContract.globalExitRootManager()).to.equal(polygonZkEVMGlobalExitRootAddress);
        expect(await rollupManagerContract.pol()).to.equal(polTokenAddress);
    });

    it('should check GlobalExitRootV2', async () => {
        const PolygonZkEVMGlobalExitRootV2Factory = await ethers.getContractFactory('AgglayerGER');
        const PolygonZkEVMGlobalExitRootV2Contract = PolygonZkEVMGlobalExitRootV2Factory.attach(
            polygonZkEVMGlobalExitRootAddress,
        ) as AgglayerGER;
        expect(PolygonZkEVMGlobalExitRootV2Contract.target).to.equal(polygonZkEVMGlobalExitRootAddress);
        expect(await PolygonZkEVMGlobalExitRootV2Contract.bridgeAddress()).to.equal(polygonZkEVMBridgeAddress);
        expect(await PolygonZkEVMGlobalExitRootV2Contract.rollupManager()).to.equal(polygonRollupManagerAddress);
        // Check already initialized
        await expect(PolygonZkEVMGlobalExitRootV2Contract.initialize()).to.be.revertedWith(
            'Initializable: contract is already initialized',
        );
    });

    it('should check AgglayerBridge', async () => {
        const PolygonZkEVMBridgeV2Factory = await ethers.getContractFactory('AgglayerBridge');
        const PolygonZkEVMBridgeV2Contract = PolygonZkEVMBridgeV2Factory.attach(
            polygonZkEVMBridgeAddress,
        ) as AgglayerBridge;
        expect(PolygonZkEVMBridgeV2Contract.target).to.equal(polygonZkEVMBridgeAddress);
        expect(await PolygonZkEVMBridgeV2Contract.globalExitRootManager()).to.equal(polygonZkEVMGlobalExitRootAddress);
        expect(await PolygonZkEVMBridgeV2Contract.polygonRollupManager()).to.equal(polygonRollupManagerAddress);
        // Check already initialized
        await expect(
            PolygonZkEVMBridgeV2Contract.initialize(
                0,
                ethers.ZeroAddress, // zero for ether
                ethers.ZeroAddress, // zero for ether
                polygonZkEVMGlobalExitRootAddress,
                polygonRollupManagerAddress,
                '0x',
            ),
        ).to.be.revertedWith('Initializable: contract is already initialized');
    });

    it('should check AgglayerGateway', async () => {
        const AgglayerGatewayFactory = await ethers.getContractFactory('AgglayerGateway');
        const AgglayerGatewayContract = AgglayerGatewayFactory.attach(aggLayerGatewayAddress) as AgglayerGateway;
        expect(AgglayerGatewayContract.target).to.equal(aggLayerGatewayAddress);
        expect(await AgglayerGatewayContract.hasRole(DEFAULT_ADMIN_ROLE, admin)).to.be.equal(true);
        expect(await AgglayerGatewayContract.hasRole(AGGCHAIN_DEFAULT_VKEY_ROLE, admin)).to.be.equal(true);
        expect(await AgglayerGatewayContract.hasRole(AL_ADD_PP_ROUTE_ROLE, admin)).to.be.equal(true);
        expect(await AgglayerGatewayContract.hasRole(AL_FREEZE_PP_ROUTE_ROLE, admin)).to.be.equal(true);
        expect(await AgglayerGatewayContract.hasRole(AL_MULTISIG_ROLE, admin)).to.be.equal(true);
    });
});
