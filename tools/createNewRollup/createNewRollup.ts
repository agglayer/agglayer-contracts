/* eslint-disable no-await-in-loop, no-use-before-define, no-lonely-if */
/* eslint-disable no-console, no-inner-declarations, no-undef, import/no-unresolved */
import { expect } from 'chai';
import path = require('path');
import fs = require('fs');
import * as dotenv from 'dotenv';
import { ethers, upgrades } from 'hardhat';
import { VerifierType } from '../../src/pessimistic-utils';
import { genOperation, transactionTypes, convertBigIntsToNumbers } from '../utils';
import { AGGCHAIN_CONTRACT_NAMES, encodeInitAggchainManager } from '../../src/utils-common-aggchain';
import { DEFAULT_ADMIN_ROLE, CREATE_ROLLUP_ROLE } from '../../src/constants';
import createRollupParameters from './create_new_rollup.json';
import { logger } from '../../src/logger';
import { AgglayerManager, AgglayerBridge } from '../../typechain-types';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

async function main() {
    logger.info(`Starting script to create new rollup from ${createRollupParameters.type}...`);
    const outputJson = {} as any;
    const dateStr = new Date().toISOString();
    const destPath = createRollupParameters.outputPath
        ? path.join(__dirname, createRollupParameters.outputPath)
        : path.join(__dirname, `create_new_rollup_output_${createRollupParameters.type}_${dateStr}.json`);

    /*
     * Check deploy parameters
     * Check that every necessary parameter is fulfilled
     */
    const mandatoryDeploymentParameters = [
        'trustedSequencerURL',
        'networkName',
        'trustedSequencer',
        'chainID',
        'rollupAdminAddress',
        'consensusContractName',
        'rollupManagerAddress',
        'rollupTypeId',
        'gasTokenAddress',
        'type',
    ];
    // check create rollup type
    switch (createRollupParameters.type) {
        case transactionTypes.EOA:
        case transactionTypes.MULTISIG:
            break;
        case transactionTypes.TIMELOCK:
            mandatoryDeploymentParameters.push('timelockDelay');
            break;
        default:
            throw new Error(`Invalid type ${createRollupParameters.type}`);
    }

    mandatoryDeploymentParameters.forEach((parameterName: string) => {
        const value = createRollupParameters[parameterName as keyof typeof createRollupParameters];
        if (value === undefined || value === '') {
            throw new Error(`Missing parameter: ${parameterName}`);
        }
    });

    // trustedSequencerURL, networkName and rollupAdminAddress are set later by the aggchain manager (initializeRollup tool)
    const { chainID, consensusContractName } = createRollupParameters;

    // Check supported consensus is correct
    // Only aggchains (VerifierType.ALGateway) can be created: StateTransition and Pessimistic consensus are deprecated
    const supportedAggchainsArray = Object.values(AGGCHAIN_CONTRACT_NAMES);

    if (!supportedAggchainsArray.includes(consensusContractName)) {
        throw new Error(
            `Consensus contract ${consensusContractName} not supported, supported contracts are: ${supportedAggchainsArray}`,
        );
    }

    // Load provider
    let currentProvider = ethers.provider;
    if (createRollupParameters.multiplierGas || createRollupParameters.maxFeePerGas) {
        if (process.env.HARDHAT_NETWORK !== 'hardhat') {
            currentProvider = ethers.getDefaultProvider(
                `https://${process.env.HARDHAT_NETWORK}.infura.io/v3/${process.env.INFURA_PROJECT_ID}`,
            ) as any;
            if (createRollupParameters.maxPriorityFeePerGas && createRollupParameters.maxFeePerGas) {
                logger.info(
                    `Hardcoded gas used: MaxPriority${createRollupParameters.maxPriorityFeePerGas} gwei, MaxFee${createRollupParameters.maxFeePerGas} gwei`,
                );
                const FEE_DATA = new ethers.FeeData(
                    null,
                    ethers.parseUnits(createRollupParameters.maxFeePerGas, 'gwei'),
                    ethers.parseUnits(createRollupParameters.maxPriorityFeePerGas, 'gwei'),
                );

                currentProvider.getFeeData = async () => FEE_DATA;
            } else {
                logger.info(`Multiplier gas used: ${createRollupParameters.multiplierGas}`);
                async function overrideFeeData() {
                    const feeData = await ethers.provider.getFeeData();
                    return new ethers.FeeData(
                        null,
                        ((feeData.maxFeePerGas as bigint) * BigInt(createRollupParameters.multiplierGas)) / 1000n,
                        ((feeData.maxPriorityFeePerGas as bigint) * BigInt(createRollupParameters.multiplierGas)) /
                            1000n,
                    );
                }
                currentProvider.getFeeData = overrideFeeData;
            }
        }
    }

    // Load deployer
    let deployer;
    if (createRollupParameters.deployerPvtKey) {
        deployer = new ethers.Wallet(createRollupParameters.deployerPvtKey, currentProvider);
    } else if (process.env.MNEMONIC) {
        deployer = ethers.HDNodeWallet.fromMnemonic(
            ethers.Mnemonic.fromPhrase(process.env.MNEMONIC),
            "m/44'/60'/0'/0/0",
        ).connect(currentProvider);
    } else {
        [deployer] = await ethers.getSigners();
    }

    // Load Rollup manager
    const PolygonRollupManagerFactory = await ethers.getContractFactory('AgglayerManager', deployer);
    const rollupManagerContract = PolygonRollupManagerFactory.attach(
        createRollupParameters.rollupManagerAddress,
    ) as AgglayerManager;

    // Check chainID
    let rollupID = await rollupManagerContract.chainIDToRollupID(chainID);
    if (Number(rollupID) !== 0) {
        throw new Error(`Rollup with chainID ${chainID} already exists`);
    }
    // Check rollupTypeId
    const rollupType = await rollupManagerContract.rollupTypeMap(createRollupParameters.rollupTypeId);
    const consensusContractAddress = rollupType[0];
    const verifierType = Number(rollupType[3]);
    if (verifierType !== VerifierType.ALGateway) {
        throw new Error(
            `Mismatch RollupTypeID: Verifier type should be ${VerifierType.ALGateway} for ${consensusContractName}`,
        );
    }

    // Get rollup address deterministically
    const nonce = await currentProvider.getTransactionCount(rollupManagerContract.target);
    const createdRollupAddress = ethers.getCreateAddress({
        from: rollupManagerContract.target as string,
        nonce,
    });
    // Populate output json
    outputJson.consensusContractName = consensusContractName;
    outputJson.rollupAddress = createdRollupAddress;
    outputJson.genesis = rollupType.genesis;
    outputJson.gasTokenAddress = createRollupParameters.gasTokenAddress;
    outputJson.rollupManagerAddress = createRollupParameters.rollupManagerAddress;

    // Aggchains are initialized by the aggchain manager after creation
    const initializeBytes = encodeInitAggchainManager(createRollupParameters.aggchainParams.aggchainManager);

    if (createRollupParameters.type === transactionTypes.TIMELOCK) {
        logger.info('Creating timelock txs for rollup creation...');
        const salt = createRollupParameters.timelockSalt || ethers.ZeroHash;
        const predecessor = ethers.ZeroHash;
        const timelockContractFactory = await ethers.getContractFactory('PolygonZkEVMTimelock', deployer);
        const operation = genOperation(
            createRollupParameters.rollupManagerAddress,
            0, // value
            PolygonRollupManagerFactory.interface.encodeFunctionData('attachAggchainToAL', [
                createRollupParameters.rollupTypeId,
                chainID,
                initializeBytes,
            ]),
            predecessor, // predecessor
            salt, // salt
        );
        // Schedule operation
        const scheduleData = timelockContractFactory.interface.encodeFunctionData('schedule', [
            operation.target,
            operation.value,
            operation.data,
            operation.predecessor,
            operation.salt,
            createRollupParameters.timelockDelay,
        ]);
        // Execute operation
        const executeData = timelockContractFactory.interface.encodeFunctionData('execute', [
            operation.target,
            operation.value,
            operation.data,
            operation.predecessor,
            operation.salt,
        ]);
        logger.info({ scheduleData });
        logger.info({ executeData });
        outputJson.scheduleData = scheduleData;
        outputJson.executeData = executeData;
        // Decode the scheduleData for better readability
        const timelockTx = timelockContractFactory.interface.parseTransaction({
            data: scheduleData,
        });
        const paramsArray = timelockTx?.fragment.inputs;
        const objectDecoded = {};
        for (let i = 0; i < paramsArray?.length; i++) {
            const currentParam = paramsArray[i];

            objectDecoded[currentParam.name] = timelockTx?.args[i];

            if (currentParam.name === 'data') {
                const decodedRollupManagerData = PolygonRollupManagerFactory.interface.parseTransaction({
                    data: timelockTx?.args[i],
                });
                const objectDecodedData = {};
                const paramsArrayData = decodedRollupManagerData?.fragment.inputs;

                for (let j = 0; j < paramsArrayData?.length; j++) {
                    const currentParamData = paramsArrayData[j];
                    objectDecodedData[currentParamData.name] = decodedRollupManagerData?.args[j];
                }
                objectDecoded.decodedData = objectDecodedData;
            }
        }

        outputJson.decodedScheduleData = convertBigIntsToNumbers(objectDecoded);
        fs.writeFileSync(destPath, JSON.stringify(outputJson, null, 1));
        logger.info(`Finished script, output saved at: ${destPath}`);
        process.exit(0);
    } else if (createRollupParameters.type === transactionTypes.MULTISIG) {
        logger.info('Creating calldata for rollup creation from multisig...');
        const txDeployRollupCalldata = PolygonRollupManagerFactory.interface.encodeFunctionData('attachAggchainToAL', [
            createRollupParameters.rollupTypeId,
            chainID,
            initializeBytes,
        ]);
        outputJson.txDeployRollupCalldata = txDeployRollupCalldata;
        fs.writeFileSync(destPath, JSON.stringify(outputJson, null, 1));
        logger.info(`Finished script, output saved at: ${destPath}`);
        process.exit(0);
    } else {
        // EOA: the deployer creates the rollup, so it needs CREATE_ROLLUP_ROLE (granted here if it is the admin)
        if ((await rollupManagerContract.hasRole(CREATE_ROLLUP_ROLE, deployer.address)) === false) {
            if ((await rollupManagerContract.hasRole(DEFAULT_ADMIN_ROLE, deployer.address)) === false) {
                throw new Error(
                    `Deployer ${deployer.address} has neither CREATE_ROLLUP_ROLE nor the admin role to grant it. Use the Timelock or Multisig type to generate the calldata`,
                );
            }
            await (await rollupManagerContract.grantRole(CREATE_ROLLUP_ROLE, deployer.address)).wait();
        }

        logger.info('Deploying rollup....');
        // Create new rollup
        const txDeployRollup = await rollupManagerContract.attachAggchainToAL(
            createRollupParameters.rollupTypeId,
            chainID,
            initializeBytes,
        );

        const receipt = (await txDeployRollup.wait()) as any;
        const blockDeploymentRollup = await receipt?.getBlock();

        outputJson.createRollupBlockNumber = blockDeploymentRollup.number;
        logger.info('#######################\n');
        logger.info(
            `Created new ${consensusContractName} Rollup: ${createdRollupAddress} with rollupTypeId: ${createRollupParameters.rollupTypeId}`,
        );

        // Assert admin address
        expect(await upgrades.erc1967.getAdminAddress(createdRollupAddress)).to.be.equal(rollupManagerContract.target);
        expect(await upgrades.erc1967.getImplementationAddress(createdRollupAddress)).to.be.equal(
            consensusContractAddress,
        );
    }
    // Update rollupId
    rollupID = await rollupManagerContract.chainIDToRollupID(chainID);

    // Check the gas token: an ERC20 must be deployed at its address
    // Get bridge instance
    const bridgeFactory = await ethers.getContractFactory('AgglayerBridge', deployer);
    const bridgeContractAddress = await rollupManagerContract.bridgeAddress();
    const rollupBridgeContract = bridgeFactory.attach(bridgeContractAddress) as AgglayerBridge;
    if (
        ethers.isAddress(createRollupParameters.gasTokenAddress) &&
        createRollupParameters.gasTokenAddress !== ethers.ZeroAddress
    ) {
        // Get token metadata
        const gasTokenMetadata = await rollupBridgeContract.getTokenMetadata(createRollupParameters.gasTokenAddress);
        outputJson.gasTokenMetadata = gasTokenMetadata;
        // If gas token metadata includes `0x124e4f545f56414c49445f454e434f44494e47 (NOT_VALID_ENCODING)` means there is no erc20 token deployed at the selected gas token network
        if (gasTokenMetadata.includes('124e4f545f56414c49445f454e434f44494e47')) {
            throw new Error(
                `Invalid gas token address, no ERC20 token deployed at the selected gas token network ${createRollupParameters.gasTokenAddress}`,
            );
        }
    }

    // The sovereign genesis is not created here: once the rollup is created, create it with `tools/createSovereignGenesisAnvil`
    outputJson.rollupID = Number(rollupID);

    fs.writeFileSync(destPath, JSON.stringify(outputJson, null, 1));
    logger.info(`Finished script, output saved at: ${destPath}`);
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
