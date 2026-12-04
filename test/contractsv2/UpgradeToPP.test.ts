/* eslint-disable no-unsafe-optional-chaining */
/* eslint-disable @typescript-eslint/no-unused-expressions */
/* eslint-disable @typescript-eslint/no-use-before-define */
/* eslint-disable no-plusplus, no-await-in-loop */
import { expect } from 'chai';
import { ethers, upgrades } from 'hardhat';
import {
    ERC20PermitMock,
    VerifierRollupHelperMock,
    AgglayerBridge,
    AgglayerGER,
    AgglayerManagerMock,
    PolygonValidiumEtrog,
    AggchainECDSAMultisig,
    AggchainFEP,
} from '../../typechain-types';
import { encodeInitializeBytesLegacy } from '../../src/utils-common-aggchain';
import { VerifierType, computeRandomBytes } from '../../src/pessimistic-utils';
import { AL_MULTISIG_ROLE } from '../../src/constants';
import { calculateAccInputHashetrog } from '../../src/utils';
import { deployRollupManagerV12, upgradeToCurrentRollupManager } from './helpers/helpers-rollup-manager';

describe('Upgradeable to PPV2 or ALGateway', () => {
    let deployer: any;
    let timelock: any;
    let emergencyCouncil: any;
    let trustedAggregator: any;
    let trustedSequencer: any;
    let admin: any;
    let aggLayerAdmin: any;

    let polTokenContract: ERC20PermitMock;
    let verifierContract: VerifierRollupHelperMock;
    let polygonZkEVMBridgeContract: AgglayerBridge;
    let polygonZkEVMGlobalExitRoot: AgglayerGER;
    // StateTransition rollups are created on the archived v12 AgglayerManager, then the proxy is upgraded to AgglayerManagerMock
    let rollupManagerContract: AgglayerManagerMock | any;
    let rollupManagerConstructorArgs: any[];
    let aggchainECDSAContract: AggchainECDSAMultisig;

    const networkIDMainnet = 0;

    let firstDeployment = true;
    const newCreatedRollupID = 1;
    const polTokenName = 'POL Token';
    const polTokenSymbol = 'POL';
    const polTokenInitialBalance = ethers.parseEther('20000000');

    const rollupTypeIDAlGateway = 1;

    const PESSIMISTIC_SELECTOR = '0x00000001';
    // calculate aggchainHash
    const newStateRoot = ethers.id('newStateRoot');
    const aggchainVKeySelector = '0x12340001';
    const CUSTOM_DATA_ECDSA = '0x';

    beforeEach('Deploy contracts & add type pp', async () => {
        upgrades.silenceWarnings();

        // load signers
        [deployer, trustedAggregator, trustedSequencer, admin, timelock, emergencyCouncil, , aggLayerAdmin] =
            await ethers.getSigners();

        // deploy mock verifier
        const VerifierRollupHelperFactory = await ethers.getContractFactory('VerifierRollupHelperMock');
        verifierContract = await VerifierRollupHelperFactory.deploy();

        // deploy pol
        const polTokenFactory = await ethers.getContractFactory('ERC20PermitMock');
        polTokenContract = await polTokenFactory.deploy(
            polTokenName,
            polTokenSymbol,
            deployer.address,
            polTokenInitialBalance,
        );

        /*
         * deploy global exit root manager
         * In order to not have trouble with nonce deploy first proxy admin
         */
        await upgrades.deployProxyAdmin();

        if ((await upgrades.admin.getInstance()).target !== '0x9fE46736679d2D9a65F0992F2272dE9f3c7fa6e0') {
            firstDeployment = false;
        }

        // deploy AgglayerGateway
        const AgglayerGatewayFactory = await ethers.getContractFactory('AgglayerGateway');
        const aggLayerGatewayContract = await upgrades.deployProxy(AgglayerGatewayFactory, [], {
            initializer: false,
            unsafeAllow: ['constructor'],
        });

        const nonceProxyBridge =
            Number(await ethers.provider.getTransactionCount(deployer.address)) + (firstDeployment ? 3 : 2);

        const nonceProxyZkevm = nonceProxyBridge + 2; // Always have to redeploy impl since the polygonZkEVMGlobalExitRoot address changes

        const precalculateBridgeAddress = ethers.getCreateAddress({
            from: deployer.address,
            nonce: nonceProxyBridge,
        });
        const precalculateRollupManagerAddress = ethers.getCreateAddress({
            from: deployer.address,
            nonce: nonceProxyZkevm,
        });
        firstDeployment = false;

        // deploy globalExitRoot
        const PolygonZkEVMGlobalExitRootFactory = await ethers.getContractFactory('AgglayerGER');
        polygonZkEVMGlobalExitRoot = await upgrades.deployProxy(PolygonZkEVMGlobalExitRootFactory, [], {
            constructorArgs: [precalculateRollupManagerAddress, precalculateBridgeAddress],
            unsafeAllow: ['constructor', 'state-variable-immutable'],
        });

        // deploy PolygonZkEVMBridge
        const polygonZkEVMBridgeFactory = await ethers.getContractFactory('AgglayerBridge');
        polygonZkEVMBridgeContract = await upgrades.deployProxy(polygonZkEVMBridgeFactory, [], {
            initializer: false,
            unsafeAllow: ['constructor', 'missing-initializer', 'missing-initializer-call'],
        });

        // deploy AgglayerManager
        // The archived v12 AgglayerManager is deployed first: it is the last version able to create StateTransition rollups
        rollupManagerConstructorArgs = [
            polygonZkEVMGlobalExitRoot.target,
            polTokenContract.target,
            polygonZkEVMBridgeContract.target,
            aggLayerGatewayContract.target,
        ];
        rollupManagerContract = await deployRollupManagerV12(rollupManagerConstructorArgs);

        // check precalculated address
        expect(precalculateBridgeAddress).to.be.equal(polygonZkEVMBridgeContract.target);
        expect(precalculateRollupManagerAddress).to.be.equal(rollupManagerContract.target);

        await expect(
            polygonZkEVMBridgeContract.initialize(
                networkIDMainnet,
                ethers.ZeroAddress, // zero for ether
                ethers.ZeroAddress, // zero for ether
                polygonZkEVMGlobalExitRoot.target,
                rollupManagerContract.target,
                '0x',
            ),
        )
            .to.emit(polygonZkEVMBridgeContract, 'AcceptProxiedTokensManagerRole')
            .withArgs(ethers.ZeroAddress, deployer.address);

        // Initialize Mock
        await rollupManagerContract.initializeMock(
            trustedAggregator.address,
            admin.address,
            timelock.address,
            emergencyCouncil.address,
        );

        // fund sequencer address with Matic tokens
        await polTokenContract.transfer(trustedSequencer.address, ethers.parseEther('1000'));

        const programVKey = '0x0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

        // Create ALGateway rollup type
        // Initialize aggLayerGateway
        await aggLayerGatewayContract.initialize(
            admin.address,
            aggLayerAdmin.address,
            aggLayerAdmin.address,
            aggLayerAdmin.address,
            PESSIMISTIC_SELECTOR,
            verifierContract.target,
            programVKey,
            admin.address, // multisigRole
            [], // signersToAdd
            0, // newThreshold
        );

        // Grant AL_MULTISIG_ROLE to initialize signers
        await aggLayerGatewayContract.connect(admin).grantRole(AL_MULTISIG_ROLE, admin.address);

        // Initialize empty signers to avoid AggchainSignersHashNotInitialized error
        await aggLayerGatewayContract.connect(admin).updateSignersAndThreshold([], [], 0);

        // create aggchainFEP implementation
        const aggchainECDSAFactory = await ethers.getContractFactory('AggchainECDSAMultisig');
        aggchainECDSAContract = await aggchainECDSAFactory.deploy(
            polygonZkEVMGlobalExitRoot.target,
            polTokenContract.target,
            polygonZkEVMBridgeContract.target,
            rollupManagerContract.target,
            aggLayerGatewayContract.target,
        );

        await aggchainECDSAContract.waitForDeployment();

        await expect(
            rollupManagerContract.connect(timelock).addNewRollupType(
                aggchainECDSAContract.target,
                ethers.ZeroAddress, // verifier
                0, // fork id
                VerifierType.ALGateway,
                ethers.ZeroHash, // genesis
                '', // description
                ethers.ZeroHash, // programVKey
            ),
        )
            .to.emit(rollupManagerContract, 'AddNewRollupType')
            .withArgs(
                1,
                aggchainECDSAContract.target,
                ethers.ZeroAddress, // verifier
                0, // fork id
                VerifierType.ALGateway,
                ethers.ZeroHash, // genesis
                '', // description
                ethers.ZeroHash, // programVKey
            );

        const aggchainVKey = computeRandomBytes(32);

        // Compose selector for generated aggchain verification key
        await expect(
            aggLayerGatewayContract.connect(aggLayerAdmin).addDefaultAggchainVKey(aggchainVKeySelector, aggchainVKey),
        )
            .to.emit(aggLayerGatewayContract, 'AddDefaultAggchainVKey')
            .withArgs(aggchainVKeySelector, aggchainVKey);
    });

    it('should create rollup type validium & migrate to ALGateway', async () => {
        // Create etrog state transition chain
        const urlSequencer = 'http://zkevm-json-rpc:8123';
        const chainID = 1000;
        const networkName = 'zkevm';
        const forkID = 0;
        const genesisRandom = '0x0000000000000000000000000000000000000000000000000000000000000001';
        const rollupVerifierType = 0;
        const description = 'zkevm test';
        const programVKey = '0x0000000000000000000000000000000000000000000000000000000000000000';

        // Native token will be ether
        const gasTokenAddress = ethers.ZeroAddress;

        // deploy validium consensus
        const validiumEtrogFactory = await ethers.getContractFactory('PolygonValidiumEtrog');
        const validiumEtrogContract = await validiumEtrogFactory.deploy(
            polygonZkEVMGlobalExitRoot.target,
            polTokenContract.target,
            polygonZkEVMBridgeContract.target,
            rollupManagerContract.target,
        );
        await validiumEtrogContract.waitForDeployment();

        // Create new rollup type validium
        const newRollupTypeID = 2;
        await expect(
            rollupManagerContract
                .connect(timelock)
                .addNewRollupType(
                    validiumEtrogContract.target,
                    verifierContract.target,
                    forkID,
                    rollupVerifierType,
                    genesisRandom,
                    description,
                    programVKey,
                ),
        )
            .to.emit(rollupManagerContract, 'AddNewRollupType')
            .withArgs(
                newRollupTypeID,
                validiumEtrogContract.target,
                verifierContract.target,
                forkID,
                rollupVerifierType,
                genesisRandom,
                description,
                programVKey,
            );

        // Create rollup
        const newSequencedBatch = 1;
        const initializeBytesLegacy = encodeInitializeBytesLegacy(
            admin.address,
            trustedSequencer.address,
            gasTokenAddress,
            urlSequencer,
            networkName,
        );
        const rollupAddress = ethers.getCreateAddress({
            from: rollupManagerContract.target as string,
            nonce: 1,
        });
        const validiumContract = validiumEtrogFactory.attach(rollupAddress) as PolygonValidiumEtrog;

        await expect(
            rollupManagerContract.connect(admin).attachAggchainToAL(newRollupTypeID, chainID, initializeBytesLegacy),
        )
            .to.emit(rollupManagerContract, 'CreateNewRollup')
            .withArgs(newCreatedRollupID, newRollupTypeID, rollupAddress, chainID, gasTokenAddress)
            .to.emit(validiumContract, 'InitialSequenceBatches')
            .to.emit(rollupManagerContract, 'OnSequenceBatches')
            .withArgs(newCreatedRollupID, newSequencedBatch);

        // Set data availability protocol
        // Create PolygonDataCommittee
        const PolygonDataCommitteeFactory = await ethers.getContractFactory('PolygonDataCommittee');
        const PolygonDataCommittee = (await upgrades.deployProxy(PolygonDataCommitteeFactory, [], {
            unsafeAllow: ['constructor'],
        })) as any as PolygonDataCommittee;
        await expect(validiumContract.connect(admin).setDataAvailabilityProtocol(PolygonDataCommittee.target))
            .to.emit(validiumContract, 'SetDataAvailabilityProtocol')
            .withArgs(PolygonDataCommittee.target);

        // Sequence a batch
        const currentTime = Number((await ethers.provider.getBlock('latest'))?.timestamp);
        const l1InfoTreeLeafCount = 0;

        const l2txData = '0x123456';
        const hashedData = ethers.keccak256(l2txData) as any;
        const sequenceValidium = {
            transactionsHash: hashedData,
            forcedGlobalExitRoot: ethers.ZeroHash,
            forcedTimestamp: 0,
            forcedBlockHashL1: ethers.ZeroHash,
        } as PolygonValidiumEtrog.ValidiumBatchDataStruct;

        const expectedAccInputHash = calculateAccInputHashetrog(
            await validiumContract.lastAccInputHash(),
            hashedData,
            await polygonZkEVMGlobalExitRoot.getRoot(),
            currentTime,
            trustedSequencer.address,
            ethers.ZeroHash,
        );
        let message = '0x';
        const walletsDataCommittee = [] as any;
        for (let i = 0; i < 3; i++) {
            const newWallet = ethers.HDNodeWallet.fromMnemonic(
                ethers.Mnemonic.fromPhrase('test test test test test test test test test test test junk'),
                `m/44'/60'/0'/0/${i}`,
            );
            walletsDataCommittee.push(newWallet);
        }
        // sort wallets
        walletsDataCommittee.sort((walleta: any, walletb: any) => {
            if (ethers.toBigInt(walleta.address) > ethers.toBigInt(walletb.address)) {
                return 1;
            }
            return -1;
        });
        const signedData = expectedAccInputHash;
        for (let i = 0; i < walletsDataCommittee.length; i++) {
            const newSignature = walletsDataCommittee[i].signingKey.sign(signedData);
            message += newSignature.serialized.slice(2);
        }
        let addrBytes = '0x';
        for (let i = 0; i < walletsDataCommittee.length; i++) {
            addrBytes += walletsDataCommittee[i].address.slice(2);
        }
        const dataAvailabilityMessage = message + addrBytes.slice(2);

        const requiredAmountOfSignatures = 3;
        const urls = ['onurl', 'twourl', 'threeurl'];
        const committeeHash = ethers.keccak256(addrBytes);
        await expect(PolygonDataCommittee.setupCommittee(requiredAmountOfSignatures, urls, addrBytes))
            .to.emit(PolygonDataCommittee, 'CommitteeUpdated')
            .withArgs(committeeHash);

        // Approve tokens
        const maticAmount = await rollupManagerContract.getBatchFee();
        await expect(polTokenContract.connect(trustedSequencer).approve(validiumContract.target, maticAmount)).to.emit(
            polTokenContract,
            'Approval',
        );
        await expect(
            validiumContract
                .connect(trustedSequencer)
                .sequenceBatchesValidium(
                    [sequenceValidium],
                    l1InfoTreeLeafCount,
                    currentTime,
                    expectedAccInputHash,
                    trustedSequencer.address,
                    dataAvailabilityMessage,
                ),
        ).to.emit(validiumContract, 'SequenceBatches');

        // Call initMigration

        // Verify pending sequenced batches
        const pendingState = 0;
        const newLocalExitRoot = '0x0000000000000000000000000000000000000000000000000000000000000123';
        const currentVerifiedBatch = 0;
        const newVerifiedBatch = newSequencedBatch + 1;
        const zkProofFFlonk = new Array(24).fill(ethers.ZeroHash);
        await rollupManagerContract
            .connect(trustedAggregator)
            .verifyBatchesTrustedAggregator(
                newCreatedRollupID,
                pendingState,
                currentVerifiedBatch,
                newVerifiedBatch,
                newLocalExitRoot,
                newStateRoot,
                trustedAggregator.address,
                zkProofFFlonk,
            );

        // Upgrade AgglayerManager: StateTransition rollups can no longer sequence nor verify batches, only migrate
        rollupManagerContract = await upgradeToCurrentRollupManager(
            rollupManagerContract.target,
            rollupManagerConstructorArgs,
        );

        const rollupData = await rollupManagerContract.rollupIDToRollupDataV2Deserialized(newCreatedRollupID);
        const lastBatchSequenced = rollupData[5];
        const lastBatchVerified = rollupData[6];
        expect(lastBatchSequenced).to.be.equal(lastBatchVerified);

        const aggchainECDSAFactory = await ethers.getContractFactory('AggchainECDSAMultisig');
        const upgradeData = aggchainECDSAFactory.interface.encodeFunctionData('migrateFromLegacyConsensus()');

        await expect(
            rollupManagerContract
                .connect(timelock)
                .initMigration(newCreatedRollupID, rollupTypeIDAlGateway, upgradeData),
        )
            .to.emit(rollupManagerContract, 'InitMigration')
            .withArgs(newCreatedRollupID, rollupTypeIDAlGateway)
            .to.emit(rollupManagerContract, 'UpdateRollup')
            .withArgs(newCreatedRollupID, rollupTypeIDAlGateway, newVerifiedBatch);

        expect(await rollupManagerContract.isRollupMigrating(newCreatedRollupID)).to.be.equal(true);

        // Verify PP with mock "bootstrapBatch"
        const lastL1InfoTreeLeafCount = await polygonZkEVMGlobalExitRoot.depositCount();
        const newWrongLER = '0x0000000000000000000000000000000000000000000000000000000000000001';
        const lastLER = rollupData[4];
        const newPPRoot = computeRandomBytes(32);
        const proofPP = '0x00';
        const proofWithSelector = `${PESSIMISTIC_SELECTOR}${proofPP.slice(2)}`;

        await expect(
            rollupManagerContract
                .connect(trustedAggregator)
                .verifyPessimisticTrustedAggregator(
                    newCreatedRollupID,
                    lastL1InfoTreeLeafCount,
                    newWrongLER,
                    newPPRoot,
                    proofWithSelector,
                    CUSTOM_DATA_ECDSA,
                ),
        ).to.be.revertedWithCustomError(rollupManagerContract, 'InvalidNewLocalExitRoot');

        // // Ensure signers hash initialized (empty)
        // await aggchainECDSARollupContract.connect(aggchainManager).updateSignersAndThreshold([], [], 0);

        const prevPP = ethers.ZeroHash;
        const prevLER = ethers.ZeroHash;
        const lastL1InfoTreeRoot = await polygonZkEVMGlobalExitRoot.l1InfoRootMap(lastL1InfoTreeLeafCount);
        await expect(
            rollupManagerContract
                .connect(trustedAggregator)
                .verifyPessimisticTrustedAggregator(
                    newCreatedRollupID,
                    lastL1InfoTreeLeafCount,
                    lastLER,
                    newPPRoot,
                    proofWithSelector,
                    CUSTOM_DATA_ECDSA,
                ),
        )
            .to.emit(rollupManagerContract, 'CompletedMigration')
            .withArgs(newCreatedRollupID)
            .to.emit(rollupManagerContract, 'VerifyBatchesTrustedAggregator')
            .withArgs(newCreatedRollupID, 0, ethers.ZeroHash, lastLER, trustedAggregator.address)
            .to.emit(rollupManagerContract, 'VerifyPessimisticStateTransition')
            .withArgs(
                newCreatedRollupID,
                prevPP,
                newPPRoot,
                prevLER,
                lastLER,
                lastL1InfoTreeRoot,
                trustedAggregator.address,
            );

        expect(await rollupManagerContract.isRollupMigrating(newCreatedRollupID)).to.be.equal(false);
    });

    it('should create rollup type zkevm etrog & migrate to ALGateway ECDSA multisig & update to FEP', async () => {
        // Create etrog state transition chain
        const urlSequencer = 'http://zkevm-json-rpc:8123';
        const chainID = 1000;
        const networkName = 'zkevm';
        const forkID = 0;
        const genesisRandom = '0x0000000000000000000000000000000000000000000000000000000000000001';
        const rollupVerifierType = 0;
        const description = 'zkevm test';
        const programVKey = '0x0000000000000000000000000000000000000000000000000000000000000000';
        const gasTokenAddress = ethers.ZeroAddress;

        // Create zkEVM implementation
        const PolygonZKEVMV2Factory = await ethers.getContractFactory('PolygonZkEVMEtrog');
        const PolygonZKEVMV2Contract = await PolygonZKEVMV2Factory.deploy(
            polygonZkEVMGlobalExitRoot.target,
            polTokenContract.target,
            polygonZkEVMBridgeContract.target,
            rollupManagerContract.target,
        );
        await PolygonZKEVMV2Contract.waitForDeployment();

        // Create new rollup type zkevm etrog
        const newRollupTypeID = 2;
        await rollupManagerContract
            .connect(timelock)
            .addNewRollupType(
                PolygonZKEVMV2Contract.target,
                verifierContract.target,
                forkID,
                rollupVerifierType,
                genesisRandom,
                description,
                programVKey,
            );

        // Create rollup: batch 1 (initial batch) is sequenced
        const newSequencedBatch = 1;
        const initializeBytesLegacy = encodeInitializeBytesLegacy(
            admin.address,
            trustedSequencer.address,
            gasTokenAddress,
            urlSequencer,
            networkName,
        );
        const rollupAddress = ethers.getCreateAddress({
            from: rollupManagerContract.target as string,
            nonce: 1,
        });
        await expect(
            rollupManagerContract.connect(admin).attachAggchainToAL(newRollupTypeID, chainID, initializeBytesLegacy),
        )
            .to.emit(rollupManagerContract, 'CreateNewRollup')
            .withArgs(newCreatedRollupID, newRollupTypeID, rollupAddress, chainID, gasTokenAddress);

        // Verify all sequenced batches
        const newLocalExitRoot = '0x0000000000000000000000000000000000000000000000000000000000000123';
        const zkProofFFlonk = new Array(24).fill(ethers.ZeroHash);
        await rollupManagerContract.connect(trustedAggregator).verifyBatchesTrustedAggregator(
            newCreatedRollupID,
            0, // pendingState
            0, // currentVerifiedBatch
            newSequencedBatch,
            newLocalExitRoot,
            newStateRoot,
            trustedAggregator.address,
            zkProofFFlonk,
        );

        // Upgrade AgglayerManager: StateTransition rollups can no longer sequence nor verify batches, only migrate
        rollupManagerContract = await upgradeToCurrentRollupManager(
            rollupManagerContract.target,
            rollupManagerConstructorArgs,
        );

        // Create FEP rollup type
        const aggchainFEPFactory = await ethers.getContractFactory('AggchainFEP');
        const aggchainFEPImplementation = await aggchainFEPFactory.deploy(
            polygonZkEVMGlobalExitRoot.target,
            polTokenContract.target,
            polygonZkEVMBridgeContract.target,
            rollupManagerContract.target,
            await rollupManagerContract.aggLayerGateway(),
        );
        await aggchainFEPImplementation.waitForDeployment();
        const rollupTypeIDFEP = 3;
        await rollupManagerContract.connect(timelock).addNewRollupType(
            aggchainFEPImplementation.target,
            ethers.ZeroAddress, // verifier
            0, // fork id
            VerifierType.ALGateway,
            ethers.ZeroHash, // genesis
            '', // description
            ethers.ZeroHash, // programVKey
        );

        const initParams = {
            l2BlockTime: 2,
            rollupConfigHash: computeRandomBytes(32),
            startingOutputRoot: computeRandomBytes(32),
            startingBlockNumber: 100,
            startingTimestamp: (await ethers.provider.getBlock('latest'))?.timestamp || 0,
            submissionInterval: 100,
            optimisticModeManager: admin.address,
            aggregationVkey: computeRandomBytes(32),
            rangeVkeyCommitment: computeRandomBytes(32),
        };

        // A state transition chain can not be migrated directly to FEP: initializeFromLegacyConsensus no longer exists
        const legacyInitializeFEPData = new ethers.Interface([
            'function initializeFromLegacyConsensus((uint256,bytes32,bytes32,uint256,uint256,uint256,address,bytes32,bytes32),bool,bool,bytes32,bytes4,(address,string)[],uint256)',
        ]).encodeFunctionData('initializeFromLegacyConsensus', [
            Object.values(initParams),
            false, // useDefaultVkeys
            false, // useDefaultSigners
            ethers.ZeroHash, // initOwnedAggchainVKey
            '0x00010001', // initAggchainVKeySelector
            [], // signersToAdd
            0, // newThreshold
        ]);
        await expect(
            rollupManagerContract
                .connect(timelock)
                .initMigration(newCreatedRollupID, rollupTypeIDFEP, legacyInitializeFEPData),
        ).to.be.reverted;

        // Step 1: initMigration to ALGateway ECDSA multisig
        const aggchainECDSAFactory = await ethers.getContractFactory('AggchainECDSAMultisig');
        const upgradeData = aggchainECDSAFactory.interface.encodeFunctionData('migrateFromLegacyConsensus()');
        await expect(
            rollupManagerContract
                .connect(timelock)
                .initMigration(newCreatedRollupID, rollupTypeIDAlGateway, upgradeData),
        )
            .to.emit(rollupManagerContract, 'InitMigration')
            .withArgs(newCreatedRollupID, rollupTypeIDAlGateway)
            .to.emit(rollupManagerContract, 'UpdateRollup')
            .withArgs(newCreatedRollupID, rollupTypeIDAlGateway, newSequencedBatch);

        // Complete migration with a pessimistic proof bootstrapping the last LER
        const rollupData = await rollupManagerContract.rollupIDToRollupDataV2Deserialized(newCreatedRollupID);
        const lastLER = rollupData[4];
        const lastL1InfoTreeLeafCount = await polygonZkEVMGlobalExitRoot.depositCount();
        const newPPRoot = computeRandomBytes(32);
        const proofWithSelector = `${PESSIMISTIC_SELECTOR}00`;
        await expect(
            rollupManagerContract
                .connect(trustedAggregator)
                .verifyPessimisticTrustedAggregator(
                    newCreatedRollupID,
                    lastL1InfoTreeLeafCount,
                    lastLER,
                    newPPRoot,
                    proofWithSelector,
                    CUSTOM_DATA_ECDSA,
                ),
        )
            .to.emit(rollupManagerContract, 'CompletedMigration')
            .withArgs(newCreatedRollupID);
        expect(await rollupManagerContract.isRollupMigrating(newCreatedRollupID)).to.be.equal(false);

        const ECDSARollupContract = aggchainECDSAFactory.attach(rollupAddress) as AggchainECDSAMultisig;
        expect(await ECDSARollupContract.aggchainManager()).to.be.equal(admin.address);
        expect(await ECDSARollupContract.getAggchainSigners()).to.be.deep.equal([trustedSequencer.address]);
        expect(await ECDSARollupContract.threshold()).to.be.equal(1);
        const aggchainMultisigHashECDSA = await ECDSARollupContract.getAggchainMultisigHash();

        // Step 2: update to FEP and initialize from ECDSA multisig
        await expect(rollupManagerContract.connect(timelock).updateRollup(rollupAddress, rollupTypeIDFEP, '0x'))
            .to.emit(rollupManagerContract, 'UpdateRollup')
            .withArgs(newCreatedRollupID, rollupTypeIDFEP, newSequencedBatch);

        const FEPRollupContract = aggchainFEPFactory.attach(rollupAddress) as AggchainFEP;
        const ownedAggchainVKey = computeRandomBytes(32);
        await FEPRollupContract.connect(admin).initializeFromECDSAMultisig(
            initParams,
            false, // useDefaultVkeys
            ownedAggchainVKey,
            '0x00010001', // aggchainVKeySelector for FEP
        );

        // Check FEP state
        expect(await FEPRollupContract.version()).to.be.equal('v3.1.0');
        expect(await FEPRollupContract.selectedOpSuccinctConfigName()).to.be.equal(ethers.id('opsuccinct_genesis'));
        expect(await FEPRollupContract.latestOutputIndex()).to.be.equal(0);
        const l2Output = await FEPRollupContract.getL2Output(0);
        expect(l2Output.outputRoot).to.be.equal(initParams.startingOutputRoot);
        expect(l2Output.l2BlockNumber).to.be.equal(initParams.startingBlockNumber);
        expect(await FEPRollupContract.ownedAggchainVKeys('0x00010001')).to.be.equal(ownedAggchainVKey);

        // Legacy consensus and ECDSA multisig state preserved
        expect(await FEPRollupContract.admin()).to.be.equal(admin.address);
        expect(await FEPRollupContract.trustedSequencer()).to.be.equal(trustedSequencer.address);
        expect(await FEPRollupContract.trustedSequencerURL()).to.be.equal(urlSequencer);
        expect(await FEPRollupContract.networkName()).to.be.equal(networkName);
        expect(await FEPRollupContract.aggchainManager()).to.be.equal(admin.address);
        expect(await FEPRollupContract.getAggchainSigners()).to.be.deep.equal([trustedSequencer.address]);
        expect(await FEPRollupContract.threshold()).to.be.equal(1);
        expect(await FEPRollupContract.getAggchainMultisigHash()).to.be.equal(aggchainMultisigHashECDSA);

        const rollupDataFEP = await rollupManagerContract.rollupIDToRollupDataV2Deserialized(newCreatedRollupID);
        expect(rollupDataFEP[8]).to.be.equal(rollupTypeIDFEP);
        expect(rollupDataFEP[9]).to.be.equal(VerifierType.ALGateway);
    });

    it('should revert updateRollup from StateTransition to ALGateway, initMigration must be used', async () => {
        // Create rollup type validium
        const validiumEtrogFactory = await ethers.getContractFactory('PolygonValidiumEtrog');
        const validiumEtrogContract = await validiumEtrogFactory.deploy(
            polygonZkEVMGlobalExitRoot.target,
            polTokenContract.target,
            polygonZkEVMBridgeContract.target,
            rollupManagerContract.target,
        );
        await validiumEtrogContract.waitForDeployment();
        const rollupTypeIDValidium = 2;
        await rollupManagerContract
            .connect(timelock)
            .addNewRollupType(
                validiumEtrogContract.target,
                verifierContract.target,
                0,
                VerifierType.StateTransition,
                '0x0000000000000000000000000000000000000000000000000000000000000001',
                'validium',
                ethers.ZeroHash,
            );

        // Create a validium rollup with verified batches with bridges (lastLocalExitRoot != 0)
        const rollupAddress = ethers.getCreateAddress({ from: rollupManagerContract.target as string, nonce: 1 });
        await rollupManagerContract
            .connect(admin)
            .attachAggchainToAL(
                rollupTypeIDValidium,
                1000,
                encodeInitializeBytesLegacy(
                    admin.address,
                    trustedSequencer.address,
                    ethers.ZeroAddress,
                    'http://zkevm-json-rpc:8123',
                    'zkevm',
                ),
            );
        const lastLocalExitRoot = '0x0000000000000000000000000000000000000000000000000000000000000123';
        await rollupManagerContract
            .connect(trustedAggregator)
            .verifyBatchesTrustedAggregator(
                newCreatedRollupID,
                0,
                0,
                1,
                lastLocalExitRoot,
                newStateRoot,
                trustedAggregator.address,
                new Array(24).fill(ethers.ZeroHash),
            );

        // Upgrade AgglayerManager: StateTransition rollups can no longer sequence nor verify batches, only migrate
        rollupManagerContract = await upgradeToCurrentRollupManager(
            rollupManagerContract.target,
            rollupManagerConstructorArgs,
        );

        // updateRollup can not move a StateTransition rollup to ALGateway: it would skip the initMigration bootstrap
        // and leave the rollup with lastLocalExitRoot != 0 and lastPessimisticRoot == 0, which no pessimistic proof can match
        const aggchainECDSAFactory = await ethers.getContractFactory('AggchainECDSAMultisig');
        const upgradeData = aggchainECDSAFactory.interface.encodeFunctionData('migrateFromLegacyConsensus()');
        await expect(
            rollupManagerContract.connect(timelock).updateRollup(rollupAddress, rollupTypeIDAlGateway, upgradeData),
        ).to.be.revertedWithCustomError(rollupManagerContract, 'UpdateNotCompatible');

        // initMigration is still the path to ALGateway
        await expect(
            rollupManagerContract
                .connect(timelock)
                .initMigration(newCreatedRollupID, rollupTypeIDAlGateway, upgradeData),
        )
            .to.emit(rollupManagerContract, 'InitMigration')
            .withArgs(newCreatedRollupID, rollupTypeIDAlGateway);
        expect(await rollupManagerContract.isRollupMigrating(newCreatedRollupID)).to.be.equal(true);
    });

    it('should rollback unverified batches and migrate a StateTransition rollup after the AgglayerManager upgrade', async () => {
        // Create a zkEVM etrog rollup on the archived v12 AgglayerManager
        const chainID = 1000;
        const PolygonZKEVMV2Factory = await ethers.getContractFactory('PolygonZkEVMEtrog');
        const zkEVMImplementation = await PolygonZKEVMV2Factory.deploy(
            polygonZkEVMGlobalExitRoot.target,
            polTokenContract.target,
            polygonZkEVMBridgeContract.target,
            rollupManagerContract.target,
        );
        await zkEVMImplementation.waitForDeployment();

        // Two StateTransition rollup types: 2 and 3
        const stRollupTypeID = 2;
        const stRollupTypeID2 = 3;
        for (let i = 0; i < 2; i++) {
            await rollupManagerContract
                .connect(timelock)
                .addNewRollupType(
                    zkEVMImplementation.target,
                    verifierContract.target,
                    0,
                    VerifierType.StateTransition,
                    ethers.id('genesis'),
                    'zkevm test',
                    ethers.ZeroHash,
                );
        }

        const rollupAddress = ethers.getCreateAddress({ from: rollupManagerContract.target as string, nonce: 1 });
        const initializeBytesLegacy = encodeInitializeBytesLegacy(
            admin.address,
            trustedSequencer.address,
            ethers.ZeroAddress,
            'http://zkevm-json-rpc:8123',
            'zkevm',
        );
        await rollupManagerContract.connect(admin).attachAggchainToAL(stRollupTypeID, chainID, initializeBytesLegacy);

        // Verify the initial batch (1)
        const lastLocalExitRoot = ethers.id('lastLocalExitRoot');
        await rollupManagerContract
            .connect(trustedAggregator)
            .verifyBatchesTrustedAggregator(
                newCreatedRollupID,
                0,
                0,
                1,
                lastLocalExitRoot,
                newStateRoot,
                trustedAggregator.address,
                new Array(24).fill(ethers.ZeroHash),
            );

        // Sequence 2 more batches (2-3) that will never be verified
        await ethers.provider.send('hardhat_setBalance', [rollupAddress, '0x100000000000000']);
        await ethers.provider.send('hardhat_impersonateAccount', [rollupAddress]);
        const rollupSigner = await ethers.getSigner(rollupAddress);
        await rollupManagerContract.connect(rollupSigner).onSequenceBatches(2, ethers.id('accInputHash'));
        let rollupData = await rollupManagerContract.rollupIDToRollupDataV2Deserialized(newCreatedRollupID);
        expect(rollupData.lastBatchSequenced).to.be.equal(3);
        expect(rollupData.lastVerifiedBatch).to.be.equal(1);

        // Upgrade AgglayerManager
        rollupManagerContract = await upgradeToCurrentRollupManager(
            rollupManagerContract.target,
            rollupManagerConstructorArgs,
        );

        // Hermez prover functions are removed: no sequencing, verification nor batch fees
        const removedFunctions = [
            'onSequenceBatches',
            'verifyBatchesTrustedAggregator',
            'getInputSnarkBytes',
            'calculateRewardPerBatch',
            'getBatchFee',
            'getForcedBatchFee',
            'setBatchFee',
            'totalSequencedBatches',
            'totalVerifiedBatches',
        ];
        for (let i = 0; i < removedFunctions.length; i++) {
            const fn = removedFunctions[i];
            expect(rollupManagerContract.interface.getFunction(fn), fn).to.be.equal(null);
        }
        const onSequenceBatchesData = new ethers.Interface([
            'function onSequenceBatches(uint64,bytes32) returns (uint64)',
        ]).encodeFunctionData('onSequenceBatches', [1, ethers.id('accInputHash')]);
        await expect(rollupSigner.sendTransaction({ to: rollupManagerContract.target, data: onSequenceBatchesData })).to
            .be.reverted;

        // The StateTransition data is kept
        rollupData = await rollupManagerContract.rollupIDToRollupDataV2Deserialized(newCreatedRollupID);
        expect(rollupData.rollupVerifierType).to.be.equal(VerifierType.StateTransition);
        expect(rollupData.lastLocalExitRoot).to.be.equal(lastLocalExitRoot);
        expect(rollupData.lastBatchSequenced).to.be.equal(3);
        expect(await rollupManagerContract.getLastVerifiedBatch(newCreatedRollupID)).to.be.equal(1);
        expect(await rollupManagerContract.getRollupBatchNumToStateRoot(newCreatedRollupID, 1)).to.be.equal(
            newStateRoot,
        );
        expect((await rollupManagerContract.getRollupSequencedBatches(newCreatedRollupID, 3)).accInputHash).to.be.equal(
            ethers.id('accInputHash'),
        );

        // StateTransition rollup types can no longer be used: nor to create, add or update rollups
        await expect(
            rollupManagerContract.connect(admin).attachAggchainToAL(stRollupTypeID, chainID + 1, initializeBytesLegacy),
        ).to.be.revertedWithCustomError(rollupManagerContract, 'InvalidRollupType');
        await expect(
            rollupManagerContract
                .connect(timelock)
                .addNewRollupType(
                    zkEVMImplementation.target,
                    verifierContract.target,
                    0,
                    VerifierType.StateTransition,
                    ethers.id('genesis'),
                    'zkevm test',
                    ethers.ZeroHash,
                ),
        ).to.be.revertedWithCustomError(rollupManagerContract, 'InvalidRollupType');
        await expect(
            rollupManagerContract
                .connect(timelock)
                .addExistingRollup(
                    polTokenContract.target,
                    verifierContract.target,
                    0,
                    chainID + 1,
                    ethers.id('genesis'),
                    VerifierType.StateTransition,
                    ethers.ZeroHash,
                    ethers.ZeroHash,
                ),
        ).to.be.revertedWithCustomError(rollupManagerContract, 'InvalidRollupType');
        await expect(
            rollupManagerContract.connect(timelock).updateRollup(rollupAddress, stRollupTypeID2, '0x'),
        ).to.be.revertedWithCustomError(rollupManagerContract, 'InvalidRollupType');
        await expect(
            rollupManagerContract.connect(admin).updateRollupByRollupAdmin(rollupAddress, stRollupTypeID2),
        ).to.be.revertedWithCustomError(rollupManagerContract, 'InvalidRollupType');

        // StateTransition rollups can not verify pessimistic proofs before initMigration
        await expect(
            rollupManagerContract
                .connect(trustedAggregator)
                .verifyPessimisticTrustedAggregator(
                    newCreatedRollupID,
                    await polygonZkEVMGlobalExitRoot.depositCount(),
                    lastLocalExitRoot,
                    computeRandomBytes(32),
                    `${PESSIMISTIC_SELECTOR}00`,
                    CUSTOM_DATA_ECDSA,
                ),
        ).to.be.revertedWithCustomError(rollupManagerContract, 'StateTransitionChainsNotAllowed');

        // Unverified batches block the migration
        const aggchainECDSAFactory = await ethers.getContractFactory('AggchainECDSAMultisig');
        const upgradeData = aggchainECDSAFactory.interface.encodeFunctionData('migrateFromLegacyConsensus()');
        await expect(
            rollupManagerContract
                .connect(timelock)
                .initMigration(newCreatedRollupID, rollupTypeIDAlGateway, upgradeData),
        ).to.be.revertedWithCustomError(rollupManagerContract, 'AllSequencedMustBeVerified');

        // Rollback the unverified batches up to the last verified one
        // The rollup contract is not called back: its storage (lastAccInputHash) is left untouched
        const rollupContract = PolygonZKEVMV2Factory.attach(rollupAddress) as any;
        const lastAccInputHashBefore = await rollupContract.lastAccInputHash();
        const rollbackTx = rollupManagerContract.connect(timelock).rollbackBatches(rollupAddress, 1);
        await expect(rollbackTx)
            .to.emit(rollupManagerContract, 'RollbackBatches')
            .withArgs(
                newCreatedRollupID,
                1,
                (await rollupManagerContract.getRollupSequencedBatches(newCreatedRollupID, 1)).accInputHash,
            );
        const rollbackReceipt = await (await rollbackTx).wait();
        expect(rollbackReceipt?.logs.filter((log: any) => log.address === rollupAddress).length).to.be.equal(0);
        expect(await rollupContract.lastAccInputHash()).to.be.equal(lastAccInputHashBefore);
        rollupData = await rollupManagerContract.rollupIDToRollupDataV2Deserialized(newCreatedRollupID);
        expect(rollupData.lastBatchSequenced).to.be.equal(1);

        // Migrate to ALGateway
        await expect(
            rollupManagerContract
                .connect(timelock)
                .initMigration(newCreatedRollupID, rollupTypeIDAlGateway, upgradeData),
        )
            .to.emit(rollupManagerContract, 'InitMigration')
            .withArgs(newCreatedRollupID, rollupTypeIDAlGateway)
            .to.emit(rollupManagerContract, 'UpdateRollup')
            .withArgs(newCreatedRollupID, rollupTypeIDAlGateway, 1);

        // Complete the migration with the bootstrap pessimistic proof, which must match the last verified LER
        const lastL1InfoTreeLeafCount = await polygonZkEVMGlobalExitRoot.depositCount();
        await expect(
            rollupManagerContract
                .connect(trustedAggregator)
                .verifyPessimisticTrustedAggregator(
                    newCreatedRollupID,
                    lastL1InfoTreeLeafCount,
                    lastLocalExitRoot,
                    computeRandomBytes(32),
                    `${PESSIMISTIC_SELECTOR}00`,
                    CUSTOM_DATA_ECDSA,
                ),
        )
            .to.emit(rollupManagerContract, 'CompletedMigration')
            .withArgs(newCreatedRollupID);
        expect(await rollupManagerContract.isRollupMigrating(newCreatedRollupID)).to.be.equal(false);
    });

    it('should rollback and migrate a StateTransition rollup whose consensus predates the rollbackBatches callback', async () => {
        // Create a zkEVM etrog rollup on the archived v12 AgglayerManager
        const chainID = 1000;
        const PolygonZKEVMV2Factory = await ethers.getContractFactory('PolygonZkEVMEtrog');
        const zkEVMImplementation = await PolygonZKEVMV2Factory.deploy(
            polygonZkEVMGlobalExitRoot.target,
            polTokenContract.target,
            polygonZkEVMBridgeContract.target,
            rollupManagerContract.target,
        );
        await zkEVMImplementation.waitForDeployment();
        const stRollupTypeID = 2;
        await rollupManagerContract
            .connect(timelock)
            .addNewRollupType(
                zkEVMImplementation.target,
                verifierContract.target,
                0,
                VerifierType.StateTransition,
                ethers.id('genesis'),
                'zkevm test',
                ethers.ZeroHash,
            );

        const rollupAddress = ethers.getCreateAddress({ from: rollupManagerContract.target as string, nonce: 1 });
        const initializeBytesLegacy = encodeInitializeBytesLegacy(
            admin.address,
            trustedSequencer.address,
            ethers.ZeroAddress,
            'http://zkevm-json-rpc:8123',
            'zkevm',
        );
        await rollupManagerContract.connect(admin).attachAggchainToAL(stRollupTypeID, chainID, initializeBytesLegacy);

        // Verify the initial batch (1)
        const lastLocalExitRoot = ethers.id('lastLocalExitRoot');
        await rollupManagerContract
            .connect(trustedAggregator)
            .verifyBatchesTrustedAggregator(
                newCreatedRollupID,
                0,
                0,
                1,
                lastLocalExitRoot,
                newStateRoot,
                trustedAggregator.address,
                new Array(24).fill(ethers.ZeroHash),
            );

        // Sequence 2 more batches (2-3) that will never be verified
        await ethers.provider.send('hardhat_setBalance', [rollupAddress, '0x100000000000000']);
        await ethers.provider.send('hardhat_impersonateAccount', [rollupAddress]);
        const rollupSigner = await ethers.getSigner(rollupAddress);
        await rollupManagerContract.connect(rollupSigner).onSequenceBatches(2, ethers.id('accInputHash'));

        // Run the rollup on a pre-Banana consensus, which does not implement the rollbackBatches callback
        // (e.g. mainnet rollups 4 and 12)
        const preBananaFactory = await ethers.getContractFactory('PolygonZkEVMEtrogPrevious');
        const preBananaImplementation = await preBananaFactory.deploy(
            polygonZkEVMGlobalExitRoot.target,
            polTokenContract.target,
            polygonZkEVMBridgeContract.target,
            rollupManagerContract.target,
        );
        await preBananaImplementation.waitForDeployment();
        await ethers.provider.send('hardhat_setBalance', [rollupManagerContract.target, '0x100000000000000']);
        await ethers.provider.send('hardhat_impersonateAccount', [rollupManagerContract.target]);
        const rollupManagerSigner = await ethers.getSigner(rollupManagerContract.target as string);
        const proxy = new ethers.Contract(
            rollupAddress,
            ['function upgradeToAndCall(address newImplementation, bytes data)'],
            rollupManagerSigner,
        );
        await proxy.upgradeToAndCall(preBananaImplementation.target, '0x');
        // The old rollbackBatches callback reverts on this consensus
        const rollbackCallbackData = PolygonZKEVMV2Factory.interface.encodeFunctionData('rollbackBatches', [
            1,
            ethers.ZeroHash,
        ]);
        await expect(rollupManagerSigner.sendTransaction({ to: rollupAddress, data: rollbackCallbackData })).to.be
            .reverted;
        await ethers.provider.send('hardhat_stopImpersonatingAccount', [rollupManagerContract.target]);

        // Upgrade AgglayerManager
        rollupManagerContract = await upgradeToCurrentRollupManager(
            rollupManagerContract.target,
            rollupManagerConstructorArgs,
        );

        // Unverified batches block the migration
        const aggchainECDSAFactory = await ethers.getContractFactory('AggchainECDSAMultisig');
        const upgradeData = aggchainECDSAFactory.interface.encodeFunctionData('migrateFromLegacyConsensus()');
        await expect(
            rollupManagerContract
                .connect(timelock)
                .initMigration(newCreatedRollupID, rollupTypeIDAlGateway, upgradeData),
        ).to.be.revertedWithCustomError(rollupManagerContract, 'AllSequencedMustBeVerified');

        // The rollback does not depend on the consensus implementation
        await expect(rollupManagerContract.connect(timelock).rollbackBatches(rollupAddress, 1))
            .to.emit(rollupManagerContract, 'RollbackBatches')
            .withArgs(
                newCreatedRollupID,
                1,
                (await rollupManagerContract.getRollupSequencedBatches(newCreatedRollupID, 1)).accInputHash,
            );
        const rollupData = await rollupManagerContract.rollupIDToRollupDataV2Deserialized(newCreatedRollupID);
        expect(rollupData.lastBatchSequenced).to.be.equal(1);

        // Migrate to ALGateway
        await expect(
            rollupManagerContract
                .connect(timelock)
                .initMigration(newCreatedRollupID, rollupTypeIDAlGateway, upgradeData),
        )
            .to.emit(rollupManagerContract, 'InitMigration')
            .withArgs(newCreatedRollupID, rollupTypeIDAlGateway);
        expect(await rollupManagerContract.isRollupMigrating(newCreatedRollupID)).to.be.equal(true);
    });
});
