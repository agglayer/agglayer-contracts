/* eslint-disable no-console */
// WARNING: this tool has NOT been audited yet. It must be audited before its genesis is used in production.
// external dependencies
import path = require('path');
import fs = require('fs');

import * as dotenv from 'dotenv';
import { ethers, hardhatArguments } from 'hardhat';

// internal dependencies
import { AgglayerManager, AgglayerBridge } from '../../typechain-types';
import { checkParams, getGitInfo } from '../../src/utils';
import { logger } from '../../src/logger';
import { POLYGON_MULTISIG, SUPPORT_BRIDGE_PROXY, SUPPORT_GER_MANAGER_PROXY } from '../../src/constants';
import { formatGenesis, selectGenesisBase } from '../createSovereignGenesis/helpers';
import { addSAFEBytecode } from '../createSovereignGenesis/helpers-safe';
import { checkBridgeAddress } from '../utils';
import { createGenesisAnvil } from './genesis-anvil';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const DEFAULT_ANVIL_PORT = 8546;

/**
 * Check the tool parameters (same format as tools/createSovereignGenesis)
 * @param params tool parameters
 */
export function checkGenesisParameters(params: any) {
    checkParams(params, [
        'rollupManagerAddress',
        'rollupID',
        'chainID',
        'bridgeManager',
        'gasTokenAddress',
        'sovereignWETHAddress',
        'sovereignWETHAddressIsNotMintable',
        'globalExitRootRemover',
        'emergencyBridgePauser',
        'emergencyBridgeUnpauser',
        'proxiedTokensManager',
        'setPreMintAccounts',
        'setTimelockParameters',
        'useAggOracleCommittee',
    ]);

    // chainID and rollupID can be numbers or decimal strings (like in create_rollup_parameters.json)
    ['chainID', 'rollupID'].forEach((name) => {
        const value = params[name];
        const isDecimal = typeof value === 'number' || (typeof value === 'string' && /^[0-9]+$/.test(value));
        if (!isDecimal || !Number.isSafeInteger(Number(value)) || Number(value) <= 0) {
            throw new Error(`${name} must be a positive integer (number or decimal string)`);
        }
    });

    if (params.setPreMintAccounts === true) {
        if (!Array.isArray(params.preMintAccounts)) {
            throw new Error('setPreMintAccounts is set to true but missing parameter preMintAccounts');
        }
        params.preMintAccounts.forEach((preMintAccount: any) => {
            checkParams(preMintAccount, ['balance', 'address']);
            if (!ethers.isAddress(preMintAccount.address)) {
                throw new Error(`preMintAccount.address ${preMintAccount.address}: not a valid address`);
            }
        });
    }

    const isNonZeroAddress = (address: any) => ethers.isAddress(address) && address !== ethers.ZeroAddress;
    if (params.useAggOracleCommittee === true) {
        if (![undefined, '', ethers.ZeroAddress].includes(params.globalExitRootUpdater)) {
            throw new Error('globalExitRootUpdater should not be set if using aggOracleCommittee');
        }
        const validators = params.aggOracleValidators;
        if (!Array.isArray(validators) || validators.length === 0 || validators.length > 255) {
            throw new Error('aggOracleValidators must have between 1 and 255 validators');
        }
        const seen = new Set<string>();
        validators.forEach((validator: any) => {
            if (!isNonZeroAddress(validator.addr)) {
                throw new Error(`aggOracleValidators ${validator.addr}: not a valid non-zero address`);
            }
            if (seen.has(validator.addr.toLowerCase())) {
                throw new Error(`aggOracleValidators ${validator.addr}: duplicated address`);
            }
            seen.add(validator.addr.toLowerCase());
            if (typeof validator.url !== 'string') {
                throw new Error(`aggOracleValidators ${validator.addr}: url must be a string (it can be empty)`);
            }
        });
        if (!Number.isInteger(params.aggOracleThreshold) || params.aggOracleThreshold < 1) {
            throw new Error('aggOracleThreshold must exist and be bigger than 0');
        }
        if (params.aggOracleThreshold > validators.length) {
            throw new Error(
                `aggOracleThreshold must be smaller or equal than the number of aggOracleValidators (${validators.length})`,
            );
        }
        if (!isNonZeroAddress(params.aggOracleOwner)) {
            throw new Error('aggOracleOwner must be set');
        }
        if (!isNonZeroAddress(params.aggOracleProposer)) {
            throw new Error('aggOracleProposer must be set');
        }
    } else if (!isNonZeroAddress(params.globalExitRootUpdater)) {
        throw new Error('globalExitRootUpdater must be a non-zero address');
    }

    // the timelock is deployed fresh: its parameters must always be set
    if (params.setTimelockParameters !== true) {
        throw new Error('setTimelockParameters must be set to true');
    }
    if (params.timelockParameters === undefined || params.timelockParameters === '') {
        throw new Error('setTimelockParameters is set to true but missing parameter timelockParameters');
    }
    checkParams(params.timelockParameters, ['adminAddress', 'minDelay'], true);
    const { adminAddress, minDelay } = params.timelockParameters;
    if (!isNonZeroAddress(adminAddress)) {
        throw new Error('timelockParameters.adminAddress must be a non-zero address');
    }
    // Polygon multisig must never be the timelock admin of a sovereign chain
    if (adminAddress.toLowerCase() === POLYGON_MULTISIG.toLowerCase()) {
        throw new Error(`timelockParameters.adminAddress must not be the Polygon multisig (${POLYGON_MULTISIG})`);
    }
    if (!Number.isInteger(minDelay) || minDelay < 0) {
        throw new Error('timelockParameters.minDelay must be a non-negative integer');
    }

    // optional deployer of the genesis contracts (default DEFAULT_GENESIS_DEPLOYER)
    if (params.genesisDeployer !== undefined) {
        if (!isNonZeroAddress(params.genesisDeployer)) {
            throw new Error('genesisDeployer must be a non-zero address');
        }
        if (params.genesisDeployer.toLowerCase() === adminAddress.toLowerCase()) {
            throw new Error('genesisDeployer must not be timelockParameters.adminAddress');
        }
    }

    // checks like in the bridge contract
    if (
        isNonZeroAddress(params.gasTokenAddress) &&
        params.sovereignWETHAddress === ethers.ZeroAddress &&
        params.sovereignWETHAddressIsNotMintable === true
    ) {
        throw new Error(
            'InvalidSovereignWETHAddressParams: if gasTokenAddress is not 0x0, and sovereignWETHAddress is 0x0, sovereignWETHAddressIsNotMintable must be false',
        );
    }
    if (
        params.gasTokenAddress === ethers.ZeroAddress &&
        (params.sovereignWETHAddress !== ethers.ZeroAddress || params.sovereignWETHAddressIsNotMintable === true)
    ) {
        throw new Error(
            'InvalidSovereignWETHAddressParams: If gasTokenAddress is 0x0, sovereignWETHAddress must be 0x0 and sovereignWETHAddressIsNotMintable must be false',
        );
    }
}

/**
 * Get the L2 gas token information from the L1 bridge
 * @param l1Bridge L1 bridge
 * @param gasTokenAddress L1 gas token address (zero for ETH)
 */
async function getGasTokenInfo(l1Bridge: AgglayerBridge, gasTokenAddress: string) {
    if (gasTokenAddress === ethers.ZeroAddress) {
        return { gasTokenAddress: ethers.ZeroAddress, gasTokenNetwork: 0n, gasTokenMetadata: '0x' };
    }
    const gasTokenMetadata = await l1Bridge.getTokenMetadata(gasTokenAddress);
    // `NOT_VALID_ENCODING` means there is no ERC20 token deployed at the selected gas token address
    if (gasTokenMetadata.includes('124e4f545f56414c49445f454e434f44494e47')) {
        throw new Error(`Invalid gas token address, no ERC20 token deployed at ${gasTokenAddress}`);
    }
    const wrappedData = await l1Bridge.wrappedTokenToTokenInfo(gasTokenAddress);
    if (wrappedData.originNetwork !== 0n) {
        // token wrapped on L1
        return {
            gasTokenAddress: wrappedData.originTokenAddress,
            gasTokenNetwork: wrappedData.originNetwork,
            gasTokenMetadata,
        };
    }
    // L1 token
    return { gasTokenAddress, gasTokenNetwork: 0n, gasTokenMetadata };
}

/**
 * Create the sovereign genesis on Anvil
 * @param params tool parameters (create-genesis-sovereign-params.json)
 * @returns genesis, output information and the paths where they have been saved
 */
/**
 * Create the sovereign genesis
 * @param params tool parameters
 * @param genesisBasePath optional genesis base file. If not set, it is selected like createSovereignGenesis
 */
export async function main(params: any, genesisBasePath?: string) {
    logger.info('Start create-sovereign-genesis-anvil tool');
    logger.warn(
        'WARNING: createSovereignGenesisAnvil has NOT been audited yet. It must be audited before its genesis is used in production.',
    );
    checkGenesisParameters(params);
    const chainID = Number(params.chainID);
    const rollupID = Number(params.rollupID);

    // L1 contracts
    const rollupManager = (await ethers.getContractFactory('AgglayerManager')).attach(
        params.rollupManagerAddress,
    ) as AgglayerManager;
    const bridgeAddress = await rollupManager.bridgeAddress();
    const l1Bridge = (await ethers.getContractFactory('AgglayerBridge')).attach(bridgeAddress) as AgglayerBridge;

    // genesis base: the public one (mainnet, cardona) matching the on-chain bridge, otherwise ./genesis-base.json
    // It provides the addresses kept in the new genesis (bridge & GER) and the bridge balance
    const selectedGenesisBase =
        genesisBasePath === undefined
            ? selectGenesisBase(bridgeAddress)
            : {
                  name: path.basename(genesisBasePath),
                  path: genesisBasePath,
                  genesis: JSON.parse(fs.readFileSync(genesisBasePath, 'utf8')),
              };
    const genesisBase = selectedGenesisBase.genesis as any;
    logger.info(`Genesis base: ${selectedGenesisBase.name} (${selectedGenesisBase.path})`);
    checkBridgeAddress(genesisBase, bridgeAddress);
    const baseBridge = genesisBase.genesis.find((obj: any) => SUPPORT_BRIDGE_PROXY.includes(obj.contractName));
    const baseGer = genesisBase.genesis.find((obj: any) => SUPPORT_GER_MANAGER_PROXY.includes(obj.contractName));
    if (baseGer === undefined) {
        throw new Error('Genesis base without global exit root manager proxy');
    }
    // the bridge holds all the native ETH that can be bridged into the L2
    const bridgeBalance = BigInt(baseBridge.balance ?? 0);
    if (bridgeBalance === 0n) {
        throw new Error('Genesis base bridge without balance');
    }

    const gasToken = await getGasTokenInfo(l1Bridge, params.gasTokenAddress);

    logger.info('Creating the genesis on Anvil');
    const { genesis, outputAddresses, genesisDeployer } = await createGenesisAnvil({
        chainID,
        anvilPort: params.anvilPort ?? DEFAULT_ANVIL_PORT,
        bridgeAddress: baseBridge.address,
        gerAddress: baseGer.address,
        bridgeBalance,
        rollupID,
        ...gasToken,
        bridgeManager: params.bridgeManager,
        sovereignWETHAddress: params.sovereignWETHAddress,
        sovereignWETHAddressIsNotMintable: params.sovereignWETHAddressIsNotMintable,
        emergencyBridgePauser: params.emergencyBridgePauser,
        emergencyBridgeUnpauser: params.emergencyBridgeUnpauser,
        proxiedTokensManager: params.proxiedTokensManager,
        globalExitRootUpdater: params.globalExitRootUpdater,
        globalExitRootRemover: params.globalExitRootRemover,
        useAggOracleCommittee: params.useAggOracleCommittee,
        aggOracleOwner: params.aggOracleOwner,
        aggOracleProposer: params.aggOracleProposer,
        aggOracleValidators: params.aggOracleValidators,
        aggOracleThreshold: params.aggOracleThreshold,
        timelockParameters: params.timelockParameters,
        preMintAccounts: params.setPreMintAccounts === true ? params.preMintAccounts : [],
        genesisDeployer: params.genesisDeployer,
    });

    // add Safe deterministic deployment factories, Safe v1.3.0 & Safe v1.4.1-3 contracts
    logger.info('Add Safe contracts');
    let finalGenesis: any = addSAFEBytecode(genesis);

    // [names <--> address] of all the genesis contracts
    const genesisSCNames = finalGenesis.genesis.reduce((acc: any, obj: any) => {
        if (obj.bytecode !== undefined) {
            acc[obj.contractName] = obj.address;
        }
        return acc;
    }, {});

    if (params.formatGenesis !== undefined) {
        logger.info(`Formatting genesis output to: ${params.formatGenesis}`);
        finalGenesis = formatGenesis(finalGenesis, params.formatGenesis);
    }

    // output information
    const rollupData = await rollupManager.rollupIDToRollupData(rollupID);
    const totalPreMintedAmount = (params.setPreMintAccounts === true ? params.preMintAccounts : []).reduce(
        (acc: bigint, account: any) => acc + BigInt(account.balance),
        0n,
    );
    const outputJson: any = {
        gitInfo: getGitInfo(),
        network: hardhatArguments.network,
        l1ChainID: Number((await ethers.provider.getNetwork()).chainId),
        rollupManagerAddress: params.rollupManagerAddress,
        RollupManagerInfo: {
            bridgeAddress,
            globalExitRootManager: await rollupManager.globalExitRootManager(),
            pol: await rollupManager.pol(),
            rollupData: { rollupID, rollupAddress: rollupData[0] },
        },
        genesisBase: selectedGenesisBase.name,
        ...gasToken,
        gasTokenNetwork: gasToken.gasTokenNetwork.toString(),
        chainID,
        bridgeManager: params.bridgeManager,
        sovereignWETHAddress: params.sovereignWETHAddress,
        sovereignWETHAddressIsNotMintable: params.sovereignWETHAddressIsNotMintable,
        globalExitRootUpdater: outputAddresses['AggOracleCommittee proxy'] ?? params.globalExitRootUpdater,
        globalExitRootRemover: params.globalExitRootRemover,
        emergencyBridgePauser: params.emergencyBridgePauser,
        emergencyBridgeUnpauser: params.emergencyBridgeUnpauser,
        proxiedTokensManager: params.proxiedTokensManager,
        bridgeBalance: bridgeBalance.toString(),
        timelockParameters: params.timelockParameters,
        genesisDeployer,
        genesisSCNames,
    };
    if (params.setPreMintAccounts === true) {
        outputJson.preMintAccounts = params.preMintAccounts;
        outputJson.totalPreMintedAmount = totalPreMintedAmount.toString();
    }
    if (outputAddresses['WETH proxy'] !== undefined) {
        outputJson.WETHAddress = outputAddresses['WETH proxy'];
    }
    if (params.useAggOracleCommittee === true) {
        outputJson.aggOracleCommittee = {
            aggOracleOwner: params.aggOracleOwner,
            aggOracleProposer: params.aggOracleProposer,
            aggOracleValidators: params.aggOracleValidators,
            aggOracleThreshold: params.aggOracleThreshold,
        };
    }
    if (params.formatGenesis !== undefined) {
        outputJson.formatGenesis = params.formatGenesis;
    }

    // write files
    const dateStr = new Date().toISOString();
    const pathOutputGenesisJson = params.outputGenesisPath
        ? path.join(__dirname, params.outputGenesisPath)
        : path.join(__dirname, `./genesis-rollupID-${rollupID}__${dateStr}.json`);
    const pathOutputJson = params.outputPath
        ? path.join(__dirname, params.outputPath)
        : path.join(__dirname, `./output-rollupID-${rollupID}__${dateStr}.json`);
    fs.writeFileSync(pathOutputGenesisJson, JSON.stringify(finalGenesis, null, 2));
    fs.writeFileSync(pathOutputJson, JSON.stringify(outputJson, null, 2));

    logger.info('Output saved at:');
    logger.info(`   output genesis: ${pathOutputGenesisJson}`);
    logger.info(`   output info   : ${pathOutputJson}`);

    // warn about the timelock admin, it controls all the L2 upgrades
    [
        '',
        '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!',
        '!!!                               WARNING                                    !!!',
        '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!',
        `   timelockParameters.adminAddress: ${params.timelockParameters.adminAddress}`,
        `   timelockParameters.minDelay    : ${params.timelockParameters.minDelay}`,
        '',
        '   This address gets ALL the L2 timelock roles (ADMIN, PROPOSER, EXECUTOR, CANCELLER).',
        '   The L2 timelock owns the ProxyAdmin: it is the ONLY way to perform L2 upgrades',
        '   (bridge, global exit root, ...).',
        '   -> You MUST control this address on the L2.',
        '   -> If it is a Safe: DOUBLE CHECK its initial configuration on the L2',
        '      (owners, threshold, version, chain where it is deployed).',
        '!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!',
    ].forEach((line) => logger.warn(line));

    return { genesis: finalGenesis, output: outputJson, pathOutputGenesisJson, pathOutputJson };
}

if (require.main === module) {
    const paramsPath = path.join(__dirname, 'create-genesis-sovereign-params.json');
    main(JSON.parse(fs.readFileSync(paramsPath, 'utf8'))).catch((e) => {
        console.error(e);
        process.exit(1);
    });
}
