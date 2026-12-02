/* eslint-disable no-await-in-loop, no-restricted-syntax, @typescript-eslint/no-use-before-define */
// WARNING: this code has NOT been audited yet. It must be audited before its genesis is used in production.
import { ChildProcess, spawn, spawnSync } from 'child_process';
import zlib from 'zlib';
import { expect } from 'chai';
import { ethers } from 'hardhat';
import { JsonRpcProvider, JsonRpcSigner } from 'ethers';
import { GENESIS_CONTRACT_NAMES, TIMELOCK } from '../../src/constants';
import { logger } from '../../src/logger';

/// Minimum Anvil version: dumps the state with the account storage
export const MIN_ANVIL_VERSION = '1.4.0';

/// Default address that sends all the transactions on Anvil (0xE69DB8E4286264b75f289bCbDa08ABce32538F66), used when
/// `genesisDeployer` is not set. It is impersonated (nobody holds its key) and removed from the genesis
export const DEFAULT_GENESIS_DEPLOYER = ethers.getAddress(
    ethers.dataSlice(ethers.id('createSovereignGenesisAnvil.deployer'), 12),
);

/// Accounts Anvil creates or updates on its own, which are not part of the generated genesis (like in createSovereignGenesis):
/// - Arachnid deterministic deployment proxy (the Safe contracts helper adds it, with its canonical state)
/// - system contracts, depending on the Anvil version and hardfork: EIP-4788 beacon roots, EIP-2935 block hashes,
///   EIP-7002 withdrawals, EIP-7251 consolidations
/// Any other account present when Anvil starts is ignored too
const ANVIL_ACCOUNTS = [
    '0x4e59b44847b379578588920ca78fbf26c0b4956c',
    '0x000f3df6d732807ef1319fb7b8bb8522d0beac02',
    '0x0000f90827f1c53a10cb7a02335b175320002935',
    '0x00000961ef480eb55e80d19ad83579a64c007002',
    '0x0000bbddc7ce488642fb579f8b00f3a590007251',
];

const ERC1967_IMPLEMENTATION_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const ERC1967_ADMIN_SLOT = '0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103';

const PROXY_ADMIN_ARTIFACT = '@openzeppelin/contracts4/proxy/transparent/ProxyAdmin.sol:ProxyAdmin';
const PROXY_ARTIFACT =
    '@openzeppelin/contracts4/proxy/transparent/TransparentUpgradeableProxy.sol:TransparentUpgradeableProxy';
const TIMELOCK_ARTIFACT = '@openzeppelin/contracts4/governance/TimelockController.sol:TimelockController';

export interface GenesisAnvilParams {
    /// L2 chain ID
    chainID: number;
    /// Anvil port
    anvilPort: number;
    /// Addresses kept from the genesis base (same as on L1 for the bridge)
    bridgeAddress: string;
    gerAddress: string;
    /// ETH balance of the bridge in the genesis (it backs all the bridged ETH)
    bridgeBalance: bigint | string;
    /// AgglayerBridgeL2.initialize parameters
    rollupID: number;
    gasTokenAddress: string;
    gasTokenNetwork: number | bigint;
    gasTokenMetadata: string;
    bridgeManager: string;
    sovereignWETHAddress: string;
    sovereignWETHAddressIsNotMintable: boolean;
    emergencyBridgePauser: string;
    emergencyBridgeUnpauser: string;
    proxiedTokensManager: string;
    /// AgglayerGERL2.initialize parameters (the updater is the AggOracleCommittee when used)
    globalExitRootUpdater?: string;
    globalExitRootRemover: string;
    /// AggOracleCommittee
    useAggOracleCommittee: boolean;
    aggOracleOwner?: string;
    aggOracleProposer?: string;
    aggOracleValidators?: { addr: string; url: string }[];
    aggOracleThreshold?: number;
    /// L2 TimelockController: owner of the ProxyAdmin, `adminAddress` gets all its roles
    timelockParameters: { adminAddress: string; minDelay: number };
    /// Accounts credited with an initial balance
    preMintAccounts?: { address: string; balance: string }[];
    /// Address that sends all the transactions (impersonated, removed from the genesis). Default: DEFAULT_GENESIS_DEPLOYER
    /// It is the `deployer` immutable of the AgglayerBridgeL2 implementation, so it changes its bytecode
    genesisDeployer?: string;
}

export interface GenesisAnvilResult {
    /// Genesis in the legacy format ({ genesis: [{ contractName | accountName, balance, nonce, address, bytecode, storage }] })
    genesis: { genesis: any[] };
    /// [contract name <--> address] of the deployed contracts
    outputAddresses: Record<string, string>;
    /// Address that sent all the transactions
    genesisDeployer: string;
}

/**
 * Check that the installed Anvil version is at least MIN_ANVIL_VERSION
 */
export function checkAnvilVersion() {
    const result = spawnSync('anvil', ['--version'], { encoding: 'utf8' });
    if (result.status !== 0) {
        throw new Error(`Anvil is not installed (Foundry). Anvil >= ${MIN_ANVIL_VERSION} is required`);
    }
    const version = result.stdout.match(/(\d+)\.(\d+)\.(\d+)/);
    const [minMajor, minMinor, minPatch] = MIN_ANVIL_VERSION.split('.').map(Number);
    const [major, minor, patch] = (version ?? []).slice(1).map(Number);
    const isValid =
        version !== null &&
        (major > minMajor || (major === minMajor && (minor > minMinor || (minor === minMinor && patch >= minPatch))));
    if (!isValid) {
        throw new Error(`Anvil >= ${MIN_ANVIL_VERSION} is required, found: ${result.stdout.trim()}`);
    }
}

/**
 * Start a clean Anvil node, without prefunded accounts and without fees
 */
async function startAnvil(port: number, chainID: number): Promise<{ anvil: ChildProcess; provider: JsonRpcProvider }> {
    const anvil = spawn(
        'anvil',
        [
            ['--port', String(port)],
            ['--chain-id', String(chainID)],
            ['--accounts', '0'],
            ['--hardfork', 'cancun'],
            ['--block-base-fee-per-gas', '0'],
            ['--gas-price', '0'],
            ['--silent'],
        ].flat(),
        { stdio: 'ignore' },
    );
    const provider = new JsonRpcProvider(`http://127.0.0.1:${port}`, chainID, { staticNetwork: true });
    provider.pollingInterval = 100;
    for (let i = 0; i < 100; i++) {
        if (anvil.exitCode !== null) {
            throw new Error(`Anvil exited with code ${anvil.exitCode}: check port ${port} is free`);
        }
        try {
            if (Number(await provider.send('eth_chainId', [])) === chainID) {
                return { anvil, provider };
            }
        } catch (e) {
            // not ready yet
        }
        await new Promise((r) => {
            setTimeout(r, 100);
        });
    }
    anvil.kill();
    throw new Error(`Anvil did not start on port ${port}`);
}

/**
 * Dump the Anvil state accounts: { address: { nonce, balance, code, storage } }
 */
async function dumpAccounts(provider: JsonRpcProvider): Promise<Record<string, any>> {
    const dump: string = await provider.send('anvil_dumpState', []);
    const state = JSON.parse(zlib.gunzipSync(Buffer.from(dump.slice(2), 'hex')).toString('utf8'));
    return Object.fromEntries(
        Object.entries(state.accounts).map(([address, account]) => [address.toLowerCase(), account]),
    );
}

/**
 * Whether an account of the Anvil state is empty (no balance, nonce, code nor storage)
 */
function isEmptyAccount(account: any): boolean {
    return (
        BigInt(account.balance) === 0n &&
        BigInt(account.nonce) === 0n &&
        (account.code === '0x' || account.code === '') &&
        Object.values(account.storage).every((value) => BigInt(value as string) === 0n)
    );
}

/**
 * Move a contract (code, storage and nonce) to another address and clean the original one
 */
async function moveContract(provider: JsonRpcProvider, from: string, to: string) {
    const account = (await dumpAccounts(provider))[from.toLowerCase()];
    await provider.send('anvil_setCode', [to, account.code]);
    await provider.send('anvil_setNonce', [to, ethers.toQuantity(account.nonce)]);
    for (const [slot, value] of Object.entries(account.storage)) {
        await provider.send('anvil_setStorageAt', [
            to,
            ethers.toBeHex(slot as string, 32),
            ethers.toBeHex(value as string, 32),
        ]);
        await provider.send('anvil_setStorageAt', [from, ethers.toBeHex(slot as string, 32), ethers.ZeroHash]);
    }
    await provider.send('anvil_setCode', [from, '0x']);
    await provider.send('anvil_setNonce', [from, '0x0']);
}

/**
 * Create the genesis of a sovereign chain (vanilla clients) on Anvil: every contract is deployed and initialized with
 * real transactions on a clean Anvil node, and the resulting state is dumped as the genesis.
 * Only the bridge and the global exit root manager proxies keep the addresses of the genesis base (the bridge has the
 * same address as on L1): their proxies are deployed and moved there before being initialized.
 * The genesis does not include the Safe contracts nor a zkEVM state root.
 * @param params genesis parameters
 * @returns genesis in the legacy format and the deployed addresses
 */
export async function createGenesisAnvil(params: GenesisAnvilParams): Promise<GenesisAnvilResult> {
    checkAnvilVersion();

    const { anvil, provider } = await startAnvil(params.anvilPort, params.chainID);
    try {
        return await deployGenesis(provider, params);
    } finally {
        anvil.kill();
    }
}

async function deployGenesis(provider: JsonRpcProvider, params: GenesisAnvilParams): Promise<GenesisAnvilResult> {
    const { bridgeAddress, gerAddress, timelockParameters } = params;
    const names: Record<string, string> = {};
    const setName = (name: string, address: string) => {
        names[name] = ethers.getAddress(address);
    };

    // nothing else may be at the kept addresses, Anvil starts clean
    for (const address of [bridgeAddress, gerAddress]) {
        expect(await provider.getCode(address)).to.equal('0x');
    }
    const initialAccounts = Object.keys(await dumpAccounts(provider));

    // deployer: an empty account (no code, no nonce) that is none of the genesis accounts
    const genesisDeployer = ethers.getAddress(params.genesisDeployer ?? DEFAULT_GENESIS_DEPLOYER);
    const forbiddenDeployers = [
        ethers.ZeroAddress,
        bridgeAddress,
        gerAddress,
        timelockParameters.adminAddress,
        ...(params.preMintAccounts ?? []).map(({ address }) => address),
    ].map((a) => a.toLowerCase());
    if (forbiddenDeployers.includes(genesisDeployer.toLowerCase())) {
        throw new Error(
            `genesisDeployer ${genesisDeployer} must not be the zero address, the bridge, the GER, the timelock admin nor a preMintAccount`,
        );
    }
    if (
        (await provider.getCode(genesisDeployer)) !== '0x' ||
        (await provider.getTransactionCount(genesisDeployer)) !== 0
    ) {
        throw new Error(`genesisDeployer ${genesisDeployer} must be an empty account on Anvil`);
    }
    logger.info(`Genesis deployer: ${genesisDeployer}`);

    await provider.send('anvil_impersonateAccount', [genesisDeployer]);
    await provider.send('anvil_setBalance', [genesisDeployer, ethers.toQuantity(ethers.parseEther('1000'))]);
    const deployer = new JsonRpcSigner(provider, genesisDeployer);
    const factory = async (name: string) => (await ethers.getContractFactory(name)).connect(deployer);
    const deploy = async (name: string, args: any[] = []) => {
        const contract = await (await factory(name)).deploy(...args);
        await contract.waitForDeployment();
        return contract as any;
    };
    const send = async (txPromise: Promise<any>) => {
        const receipt = await (await txPromise).wait();
        expect(receipt.status).to.equal(1);
    };

    // TimelockController (OZ v4): adminAddress gets all the roles, the timelock administers itself
    logger.info('Deploying TimelockController');
    const timelock = await deploy(TIMELOCK_ARTIFACT, [
        timelockParameters.minDelay,
        [timelockParameters.adminAddress],
        [timelockParameters.adminAddress],
        timelockParameters.adminAddress,
    ]);
    setName(GENESIS_CONTRACT_NAMES.TIMELOCK, timelock.target);

    // ProxyAdmin (OZ v4), owned by the timelock
    logger.info('Deploying ProxyAdmin');
    const proxyAdmin = await deploy(PROXY_ADMIN_ARTIFACT);
    await send(proxyAdmin.transferOwnership(timelock.target));
    setName(GENESIS_CONTRACT_NAMES.PROXY_ADMIN, proxyAdmin.target);

    // AgglayerBridgeL2 implementation: its constructor deploys the TokenWrapped implementation (nonce 1), the
    // BridgeLib (nonce 2) and the AgglayerBridgeL2Module (nonce 3)
    logger.info('Deploying AgglayerBridgeL2 implementation');
    const bridgeImplementation = await deploy(GENESIS_CONTRACT_NAMES.SOVEREIGN_BRIDGE);
    setName(GENESIS_CONTRACT_NAMES.SOVEREIGN_BRIDGE_IMPLEMENTATION, bridgeImplementation.target);
    const bridgeChildren = {
        [GENESIS_CONTRACT_NAMES.TOKEN_WRAPPED_IMPLEMENTATION]: 1,
        [GENESIS_CONTRACT_NAMES.BRIDGE_LIB]: 2,
        [GENESIS_CONTRACT_NAMES.SOVEREIGN_BRIDGE_MODULE]: 3,
    };
    for (const [name, nonce] of Object.entries(bridgeChildren)) {
        const address = ethers.getCreateAddress({ from: bridgeImplementation.target, nonce });
        expect(await provider.getCode(address)).to.not.equal('0x');
        setName(name, address);
    }

    // AgglayerGERL2 implementation, pointing to the kept bridge address
    logger.info('Deploying AgglayerGERL2 implementation');
    const gerImplementation = await deploy(GENESIS_CONTRACT_NAMES.GER_L2_SOVEREIGN, [bridgeAddress]);
    setName(GENESIS_CONTRACT_NAMES.GER_L2_SOVEREIGN_IMPLEMENTATION, gerImplementation.target);

    // Bridge & GER proxies (OZ v4): deployed without initialization and moved to the kept addresses. The bridge must be
    // initialized at its final address since it deploys the WETH token with CREATE2 during the initialization
    logger.info('Deploying bridge & GER proxies and moving them to the genesis base addresses');
    const temporaryBridgeProxy = await deploy(PROXY_ARTIFACT, [bridgeImplementation.target, proxyAdmin.target, '0x']);
    const temporaryGerProxy = await deploy(PROXY_ARTIFACT, [gerImplementation.target, proxyAdmin.target, '0x']);
    await moveContract(provider, temporaryBridgeProxy.target, bridgeAddress);
    await moveContract(provider, temporaryGerProxy.target, gerAddress);
    setName(GENESIS_CONTRACT_NAMES.SOVEREIGN_BRIDGE_PROXY, bridgeAddress);
    setName(GENESIS_CONTRACT_NAMES.GER_L2_SOVEREIGN_PROXY, gerAddress);

    // AggOracleCommittee (proxy initialized at deployment), set as the global exit root updater
    let { globalExitRootUpdater } = params;
    if (params.useAggOracleCommittee === true) {
        logger.info('Deploying AggOracleCommittee');
        const aggOracleImplementation = await deploy('AggOracleCommittee', [gerAddress]);
        const initializeData = aggOracleImplementation.interface.encodeFunctionData('initialize', [
            params.aggOracleOwner,
            params.aggOracleProposer,
            params.aggOracleValidators,
            params.aggOracleThreshold,
        ]);
        const aggOracleProxy = await deploy(PROXY_ARTIFACT, [
            aggOracleImplementation.target,
            proxyAdmin.target,
            initializeData,
        ]);
        setName(GENESIS_CONTRACT_NAMES.AGG_ORACLE_IMPL, aggOracleImplementation.target);
        setName(GENESIS_CONTRACT_NAMES.AGG_ORACLE_PROXY, aggOracleProxy.target);
        globalExitRootUpdater = aggOracleProxy.target;
    }

    // Initialize the bridge (only the deployer can) and the GER
    logger.info('Initializing bridge & GER');
    const bridge = (await factory(GENESIS_CONTRACT_NAMES.SOVEREIGN_BRIDGE)).attach(bridgeAddress) as any;
    await send(
        bridge.initialize(
            params.rollupID,
            params.gasTokenAddress,
            params.gasTokenNetwork,
            gerAddress,
            ethers.ZeroAddress, // polygonRollupManager: always zero for sovereign chains
            params.gasTokenMetadata,
            params.bridgeManager,
            params.sovereignWETHAddress,
            params.sovereignWETHAddressIsNotMintable,
            params.emergencyBridgePauser,
            params.emergencyBridgeUnpauser,
            params.proxiedTokensManager,
        ),
    );
    const ger = (await factory(GENESIS_CONTRACT_NAMES.GER_L2_SOVEREIGN)).attach(gerAddress) as any;
    await send(ger.initialize(globalExitRootUpdater, params.globalExitRootRemover));

    // WETH token deployed by the bridge initialization (gas token chain without sovereign WETH)
    const wethAddress = await bridge.WETHToken();
    const deployedWETH =
        params.gasTokenAddress !== ethers.ZeroAddress && params.sovereignWETHAddress === ethers.ZeroAddress;
    if (deployedWETH) {
        expect(await provider.getCode(wethAddress)).to.not.equal('0x');
        setName(GENESIS_CONTRACT_NAMES.WETH_PROXY, wethAddress);
    }

    // Balances: the bridge holds the bridged ETH, then the preminted accounts
    await provider.send('anvil_setBalance', [bridgeAddress, ethers.toQuantity(BigInt(params.bridgeBalance))]);
    const preMintAccounts = params.preMintAccounts ?? [];
    for (const { address, balance } of preMintAccounts) {
        if ((await provider.getCode(address)) !== '0x') {
            throw new Error(`preMintAccount ${address} code is not empty`);
        }
        await provider.send('anvil_setBalance', [address, ethers.toQuantity(BigInt(balance))]);
    }

    await checkGenesisState(provider, params, names, globalExitRootUpdater as string, genesisDeployer);

    /// /////////////////////////
    ///   DUMP THE GENESIS   ///
    /// /////////////////////////
    const accounts = await dumpAccounts(provider);
    const byAddress = Object.fromEntries(Object.entries(names).map(([name, address]) => [address.toLowerCase(), name]));
    // the block coinbase may collect the transaction tips, depending on the Anvil version: it is not part of the genesis
    const coinbase = (await provider.getBlock('latest'))?.miner ?? ethers.ZeroAddress;
    const ignored = new Set(
        [
            genesisDeployer,
            temporaryBridgeProxy.target,
            temporaryGerProxy.target,
            coinbase,
            ...ANVIL_ACCOUNTS,
            ...initialAccounts,
        ].map((a) => a.toLowerCase()),
    );
    const preMinted = new Map(preMintAccounts.map(({ address }, i) => [address.toLowerCase(), `preMintAccount_${i}`]));

    const genesis: any[] = [];
    for (const [address, account] of Object.entries(accounts)) {
        const name = byAddress[address];
        if (name !== undefined || preMinted.has(address)) {
            const entry: any = name !== undefined ? { contractName: name } : { accountName: preMinted.get(address) };
            entry.balance = BigInt(account.balance).toString();
            entry.nonce = BigInt(account.nonce).toString();
            entry.address = ethers.getAddress(address);
            if (account.code !== '0x') {
                entry.bytecode = account.code;
            }
            const storage = Object.entries(account.storage)
                .filter(([, value]) => BigInt(value as string) !== 0n)
                .map(([slot, value]) => [ethers.toBeHex(slot, 32), ethers.toBeHex(value as string, 32)])
                .sort(([a], [b]) => (a < b ? -1 : 1));
            if (storage.length > 0) {
                entry.storage = Object.fromEntries(storage);
            }
            genesis.push(entry);
        } else if (!ignored.has(address) && !isEmptyAccount(account)) {
            // only the deployed contracts and the preminted accounts may be modified (e.g. the coinbase is touched
            // but stays empty)
            throw new Error(`createGenesisAnvil: unexpected account in the Anvil state: ${address}`);
        }
    }

    // every contract and preminted account must be in the genesis
    expect(genesis.length).to.equal(Object.keys(names).length + preMinted.size);

    return { genesis: { genesis }, outputAddresses: names, genesisDeployer };
}

/**
 * Check the deployed state on Anvil
 */
async function checkGenesisState(
    provider: JsonRpcProvider,
    params: GenesisAnvilParams,
    names: Record<string, string>,
    globalExitRootUpdater: string,
    genesisDeployer: string,
) {
    const at = async (name: string, address: string) =>
        (await ethers.getContractAt(name, address)).connect(provider) as any;
    const slotAddress = async (address: string, slot: string) =>
        ethers.getAddress(ethers.dataSlice(await provider.getStorage(address, slot), 12));

    const timelockAddress = names[GENESIS_CONTRACT_NAMES.TIMELOCK];
    const proxyAdminAddress = names[GENESIS_CONTRACT_NAMES.PROXY_ADMIN];
    const { adminAddress, minDelay } = params.timelockParameters;

    // timelock: roles of the admin and of itself, the deployer has none
    const timelock = await at(TIMELOCK_ARTIFACT, timelockAddress);
    expect(await timelock.getMinDelay()).to.equal(minDelay);
    for (const role of Object.values(TIMELOCK.ROLES)) {
        expect(await timelock.hasRole(role, adminAddress)).to.equal(true);
        expect(await timelock.hasRole(role, genesisDeployer)).to.equal(false);
    }
    expect(await timelock.hasRole(TIMELOCK.ROLES.TIMELOCK_ADMIN_ROLE, timelockAddress)).to.equal(true);

    // ProxyAdmin owned by the timelock, admin of all the proxies
    expect(await (await at(PROXY_ADMIN_ARTIFACT, proxyAdminAddress)).owner()).to.equal(timelockAddress);
    const proxies = [
        [GENESIS_CONTRACT_NAMES.SOVEREIGN_BRIDGE_PROXY, GENESIS_CONTRACT_NAMES.SOVEREIGN_BRIDGE_IMPLEMENTATION],
        [GENESIS_CONTRACT_NAMES.GER_L2_SOVEREIGN_PROXY, GENESIS_CONTRACT_NAMES.GER_L2_SOVEREIGN_IMPLEMENTATION],
        [GENESIS_CONTRACT_NAMES.AGG_ORACLE_PROXY, GENESIS_CONTRACT_NAMES.AGG_ORACLE_IMPL],
    ].filter(([proxy]) => names[proxy] !== undefined);
    for (const [proxy, implementation] of proxies) {
        expect(await slotAddress(names[proxy], ERC1967_ADMIN_SLOT)).to.equal(proxyAdminAddress);
        expect(await slotAddress(names[proxy], ERC1967_IMPLEMENTATION_SLOT)).to.equal(names[implementation]);
    }

    // bridge
    const bridge = await at(GENESIS_CONTRACT_NAMES.SOVEREIGN_BRIDGE, params.bridgeAddress);
    expect(await bridge.networkID()).to.equal(params.rollupID);
    expect(await bridge.globalExitRootManager()).to.equal(ethers.getAddress(params.gerAddress));
    expect(await bridge.polygonRollupManager()).to.equal(ethers.ZeroAddress);
    expect(await bridge.bridgeManager()).to.equal(params.bridgeManager);
    expect(await bridge.emergencyBridgePauser()).to.equal(params.emergencyBridgePauser);
    expect(await bridge.emergencyBridgeUnpauser()).to.equal(params.emergencyBridgeUnpauser);
    expect(await bridge.getProxiedTokensManager()).to.equal(params.proxiedTokensManager);
    expect(await bridge.gasTokenAddress()).to.equal(params.gasTokenAddress);
    expect(await bridge.gasTokenNetwork()).to.equal(params.gasTokenNetwork);
    expect(await bridge.getWrappedTokenBridgeImplementation()).to.equal(
        names[GENESIS_CONTRACT_NAMES.TOKEN_WRAPPED_IMPLEMENTATION],
    );
    expect(await bridge.bridgeLib()).to.equal(names[GENESIS_CONTRACT_NAMES.BRIDGE_LIB]);
    if (params.sovereignWETHAddress !== ethers.ZeroAddress) {
        expect(await bridge.WETHToken()).to.equal(params.sovereignWETHAddress);
    }
    expect(await provider.getBalance(params.bridgeAddress)).to.equal(BigInt(params.bridgeBalance));

    // GER
    const ger = await at(GENESIS_CONTRACT_NAMES.GER_L2_SOVEREIGN, params.gerAddress);
    expect(await ger.bridgeAddress()).to.equal(ethers.getAddress(params.bridgeAddress));
    expect(await ger.globalExitRootUpdater()).to.equal(ethers.getAddress(globalExitRootUpdater));
    expect(await ger.globalExitRootRemover()).to.equal(params.globalExitRootRemover);

    // AggOracleCommittee
    if (params.useAggOracleCommittee === true) {
        const committee = await at('AggOracleCommittee', globalExitRootUpdater);
        expect(await committee.owner()).to.equal(params.aggOracleOwner);
        expect(await committee.proposer()).to.equal(params.aggOracleProposer);
        expect(await committee.threshold()).to.equal(params.aggOracleThreshold);
        for (const { addr } of params.aggOracleValidators as { addr: string }[]) {
            expect(await committee.isValidator(addr)).to.equal(true);
        }
    }

    // implementations have their initializers disabled (Initializable `_initialized` = 0xff): bridge at slot 0, GER at
    // slot 0x34; and the proxies are initialized: bridge reinitializer(3), GER initializer (1)
    const initializedVersion = async (address: string, slot: number) =>
        Number(BigInt(await provider.getStorage(address, slot)) & 0xffn);
    expect(await initializedVersion(names[GENESIS_CONTRACT_NAMES.SOVEREIGN_BRIDGE_IMPLEMENTATION], 0)).to.equal(0xff);
    expect(await initializedVersion(names[GENESIS_CONTRACT_NAMES.GER_L2_SOVEREIGN_IMPLEMENTATION], 0x34)).to.equal(
        0xff,
    );
    expect(await initializedVersion(params.bridgeAddress, 0)).to.equal(3);
    expect(await initializedVersion(params.gerAddress, 0x34)).to.equal(1);
}
