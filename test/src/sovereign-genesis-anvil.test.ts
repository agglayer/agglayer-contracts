/* eslint-disable no-await-in-loop, no-restricted-syntax */
import { expect } from 'chai';
import { ethers as hardhatEthers } from 'hardhat';
import { ethers } from 'ethers';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { ChildProcess, spawn, spawnSync } from 'child_process';
import { GENESIS_CONTRACT_NAMES, SUPPORT_BRIDGE_PROXY, SUPPORT_GER_MANAGER_PROXY } from '../../src/constants';
import { formatGenesis } from '../../tools/createSovereignGenesis/helpers';
import { addSAFEBytecode } from '../../tools/createSovereignGenesis/helpers-safe';
import safeContracts from '../../tools/createSovereignGenesis/safe-contracts.json';
import {
    createGenesisAnvil,
    DEFAULT_GENESIS_DEPLOYER,
    GenesisAnvilParams,
} from '../../tools/createSovereignGenesisAnvil/genesis-anvil';
import { checkGenesisParameters } from '../../tools/createSovereignGenesisAnvil/create-sovereign-genesis-anvil';

/**
 * End-to-end tests of tools/createSovereignGenesisAnvil: the genesis is created on Anvil from the mainnet genesis base
 * addresses, then a new L2 (Anvil) is booted from the generated genesis and checked, including a real bridge deposit.
 * Skipped when anvil (Foundry) is not installed.
 */
const anvilAvailable = spawnSync('anvil', ['--version']).status === 0;
const REPO_ROOT = path.join(__dirname, '../..');
const L1_CHAIN_ID = 1337;
const GENESIS_BASE = path.join(__dirname, '../../tools/createSovereignGenesis/genesis-base/mainnet.json');
const FORKS = [
    'homesteadBlock',
    'eip150Block',
    'eip155Block',
    'eip158Block',
    'byzantiumBlock',
    'constantinopleBlock',
    'petersburgBlock',
    'istanbulBlock',
    'berlinBlock',
    'londonBlock',
    'shanghaiTime',
    'cancunTime',
];

describe('Tool createSovereignGenesisAnvil', function () {
    this.timeout(600000);

    const anvils: ChildProcess[] = [];
    let nextPort = 8571;
    let tmpDir: string;
    let base: { bridge: any; ger: any };
    let accounts: string[];

    before(async function () {
        if (!anvilAvailable) {
            this.skip();
        }
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sovereign-genesis-anvil-'));
        const genesisBase = JSON.parse(fs.readFileSync(GENESIS_BASE, 'utf8'));
        base = {
            bridge: genesisBase.genesis.find((obj: any) => SUPPORT_BRIDGE_PROXY.includes(obj.contractName)),
            ger: genesisBase.genesis.find((obj: any) => SUPPORT_GER_MANAGER_PROXY.includes(obj.contractName)),
        };
        accounts = (await hardhatEthers.getSigners()).map((signer) => signer.address);
    });

    after(() => {
        anvils.forEach((anvil) => anvil.kill());
        if (tmpDir !== undefined) {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    function buildParams(chainID: number, overrides: Partial<GenesisAnvilParams> = {}): GenesisAnvilParams {
        const port = nextPort;
        nextPort += 1;
        return {
            chainID,
            anvilPort: port,
            bridgeAddress: base.bridge.address,
            gerAddress: base.ger.address,
            bridgeBalance: base.bridge.balance,
            rollupID: 42,
            gasTokenAddress: ethers.ZeroAddress,
            gasTokenNetwork: 0,
            gasTokenMetadata: '0x',
            bridgeManager: accounts[1],
            sovereignWETHAddress: ethers.ZeroAddress,
            sovereignWETHAddressIsNotMintable: false,
            emergencyBridgePauser: accounts[2],
            emergencyBridgeUnpauser: accounts[3],
            proxiedTokensManager: accounts[4],
            globalExitRootUpdater: accounts[5],
            globalExitRootRemover: accounts[6],
            useAggOracleCommittee: false,
            timelockParameters: { adminAddress: accounts[7], minDelay: 3600 },
            preMintAccounts: [{ address: accounts[8], balance: ethers.parseEther('100').toString() }],
            ...overrides,
        };
    }

    /**
     * Boot a new Anvil node: from a geth alloc (L2) or empty (L1)
     */
    async function bootL2(alloc: any, chainId: number): Promise<ethers.JsonRpcProvider> {
        const port = nextPort;
        nextPort += 1;
        let anvilArgs = ['--port', String(port), '--chain-id', String(chainId), '--silent'];
        if (alloc !== undefined) {
            const genesisPath = path.join(tmpDir, `genesis-${port}.json`);
            fs.writeFileSync(
                genesisPath,
                JSON.stringify({
                    config: { chainId, ...Object.fromEntries(FORKS.map((fork) => [fork, 0])) },
                    gasLimit: '0x1c9c380',
                    difficulty: '0x0',
                    alloc,
                }),
            );
            anvilArgs = ['--port', String(port), '--init', genesisPath, '--silent'];
        }
        anvils.push(spawn('anvil', anvilArgs, { stdio: 'ignore' }));
        const provider = new ethers.JsonRpcProvider(`http://127.0.0.1:${port}`, chainId, { staticNetwork: true });
        provider.pollingInterval = 100;
        for (let i = 0; i < 100; i++) {
            try {
                if (Number(await provider.send('eth_chainId', [])) === chainId) {
                    return provider;
                }
            } catch (e) {
                // not ready yet
            }
            await new Promise((r) => {
                setTimeout(r, 100);
            });
        }
        throw new Error(`L2 anvil did not start on port ${port}`);
    }

    async function at(name: string, address: string, runner: ethers.ContractRunner) {
        return (await hardhatEthers.getContractAt(name, address)).connect(runner) as any;
    }

    it('creates a genesis with ETH as gas token: it boots and bridges', async () => {
        const params = buildParams(1001);
        const { genesis, outputAddresses } = await createGenesisAnvil(params);
        const entries = genesis.genesis;
        const byName = (name: string) => entries.find((obj: any) => obj.contractName === name);

        // kept addresses
        expect(byName(GENESIS_CONTRACT_NAMES.SOVEREIGN_BRIDGE_PROXY).address).to.equal(base.bridge.address);
        expect(byName(GENESIS_CONTRACT_NAMES.GER_L2_SOVEREIGN_PROXY).address).to.equal(
            ethers.getAddress(base.ger.address),
        );
        expect(byName(GENESIS_CONTRACT_NAMES.SOVEREIGN_BRIDGE_PROXY).balance).to.equal(base.bridge.balance);
        expect(entries.find((obj: any) => obj.accountName === 'preMintAccount_0').address).to.equal(accounts[8]);
        // neither the deployer nor the Anvil predeploys, no WETH nor AggOracleCommittee
        const addresses = entries.map((obj: any) => obj.address.toLowerCase());
        expect(addresses).to.not.include(DEFAULT_GENESIS_DEPLOYER.toLowerCase());
        expect(addresses).to.not.include('0x4e59b44847b379578588920ca78fbf26c0b4956c');
        expect(outputAddresses).to.not.have.property(GENESIS_CONTRACT_NAMES.WETH_PROXY);
        expect(outputAddresses).to.not.have.property(GENESIS_CONTRACT_NAMES.AGG_ORACLE_PROXY);
        expect(entries.length).to.equal(10); // 9 contracts + 1 preminted account

        // boot a L2 from the genesis, with the Safe contracts, in geth format
        const contractsCount = entries.length;
        const alloc = formatGenesis(addSAFEBytecode(genesis), 'geth');
        const l2 = await bootL2(alloc, params.chainID);
        // the Safe contracts are added, including the Arachnid deterministic deployment proxy predeployed by Anvil
        expect(Object.keys(alloc).length).to.be.greaterThan(contractsCount);
        expect(Object.keys(alloc).map((a) => a.toLowerCase())).to.include(
            safeContracts.deterministicDeploymentFactories[0].address.toLowerCase(),
        );

        const bridge = await at('AgglayerBridgeL2', base.bridge.address, l2);
        expect(await bridge.networkID()).to.equal(params.rollupID);
        expect(await bridge.globalExitRootManager()).to.equal(ethers.getAddress(base.ger.address));
        expect(await bridge.bridgeManager()).to.equal(params.bridgeManager);
        expect(await bridge.getProxiedTokensManager()).to.equal(params.proxiedTokensManager);
        expect(await bridge.WETHToken()).to.equal(ethers.ZeroAddress);
        expect(await l2.getBalance(base.bridge.address)).to.equal(BigInt(base.bridge.balance));

        const ger = await at('AgglayerGERL2', base.ger.address, l2);
        expect(await ger.globalExitRootUpdater()).to.equal(params.globalExitRootUpdater);
        expect(await ger.globalExitRootRemover()).to.equal(params.globalExitRootRemover);

        const proxyAdmin = await at(
            '@openzeppelin/contracts4/proxy/transparent/ProxyAdmin.sol:ProxyAdmin',
            outputAddresses[GENESIS_CONTRACT_NAMES.PROXY_ADMIN],
            l2,
        );
        expect(await proxyAdmin.owner()).to.equal(outputAddresses[GENESIS_CONTRACT_NAMES.TIMELOCK]);
        const timelock = await at(
            '@openzeppelin/contracts4/governance/TimelockController.sol:TimelockController',
            outputAddresses[GENESIS_CONTRACT_NAMES.TIMELOCK],
            l2,
        );
        expect(await timelock.getMinDelay()).to.equal(params.timelockParameters.minDelay);
        expect(await timelock.hasRole(await timelock.PROPOSER_ROLE(), params.timelockParameters.adminAddress)).to.equal(
            true,
        );

        // the preminted account bridges a message to L1: the bridge works and updates the GER
        // (bridging ETH out would revert with LocalBalanceTreeUnderflow: no ETH has been bridged into the L2 yet)
        const user = accounts[8];
        await l2.send('anvil_impersonateAccount', [user]);
        const tx = await bridge.connect(new ethers.JsonRpcSigner(l2, user)).bridgeMessage(0, user, true, '0x1234');
        expect((await tx.wait()).status).to.equal(1);
        expect(await bridge.depositCount()).to.equal(1);
        expect(await ger.lastRollupExitRoot()).to.not.equal(ethers.ZeroHash);
    });

    it('passes tools/auditGenesis', async () => {
        const params = buildParams(1003);
        const { genesis } = await createGenesisAnvil(params);
        const finalGenesis = addSAFEBytecode(genesis);
        const genesisSCNames: Record<string, string> = {};
        finalGenesis.genesis.forEach((obj: any) => {
            if (obj.bytecode !== undefined) {
                genesisSCNames[obj.contractName] = obj.address;
            }
        });
        const files = { alloc: path.join(tmpDir, 'audit-alloc.json'), output: path.join(tmpDir, 'audit-output.json') };
        const alloc = formatGenesis(finalGenesis, 'geth');
        fs.writeFileSync(files.alloc, JSON.stringify(alloc));
        fs.writeFileSync(
            files.output,
            JSON.stringify({
                chainID: params.chainID,
                l1ChainID: L1_CHAIN_ID,
                genesisSCNames,
                timelockParameters: params.timelockParameters,
            }),
        );
        const l2 = await bootL2(alloc, params.chainID);
        const l1 = await bootL2(undefined, L1_CHAIN_ID);

        const res = spawnSync(
            'npx',
            [
                'ts-node',
                '--transpile-only',
                path.join(REPO_ROOT, 'tools/auditGenesis/audit-genesis.ts'),
                '--l2-rpc',
                (l2 as any)._getConnection().url,
                '--genesis',
                files.alloc,
                '--genesis-output',
                files.output,
                '--l1-rpc',
                (l1 as any)._getConnection().url,
            ],
            { cwd: REPO_ROOT, encoding: 'utf8', timeout: 300000 },
        );
        // eslint-disable-next-line no-control-regex
        const out = `${res.stdout}${res.stderr}`.replace(/\x1b\[[0-9;]*m/g, '');
        const report = out.match(/Report saved at: (.*)/);
        if (report !== null) {
            fs.rmSync(report[1].trim(), { force: true });
        }
        expect(res.status, out).to.equal(0);
        expect(out.split('\n').filter((line) => line.startsWith('[FAIL]'))).to.deep.equal([]);
        expect(out).to.include('Genesis timelock storage is exactly the expected one');
        expect(out).to.include('upgradeable proxies are administered by their expected admin');
        expect(out).to.include('owner at genesis is the timelock');
    });

    it('creates a genesis with a gas token and the AggOracleCommittee', async () => {
        const gasTokenMetadata = ethers.AbiCoder.defaultAbiCoder().encode(
            ['string', 'string', 'uint8'],
            ['Gas Token', 'GAS', 18],
        );
        const validators = [
            { addr: accounts[10], url: 'https://validator-1.example.com' },
            { addr: accounts[11], url: '' },
        ];
        const params = buildParams(1002, {
            gasTokenAddress: '0x1234567890123456789012345678901234567890',
            gasTokenNetwork: 0,
            gasTokenMetadata,
            globalExitRootUpdater: undefined,
            useAggOracleCommittee: true,
            aggOracleOwner: accounts[9],
            aggOracleProposer: accounts[12],
            aggOracleValidators: validators,
            aggOracleThreshold: 2,
            preMintAccounts: [],
        });
        const { genesis, outputAddresses } = await createGenesisAnvil(params);
        const committeeAddress = outputAddresses[GENESIS_CONTRACT_NAMES.AGG_ORACLE_PROXY];
        const wethAddress = outputAddresses[GENESIS_CONTRACT_NAMES.WETH_PROXY];
        expect(committeeAddress).to.not.equal(undefined);
        expect(wethAddress).to.not.equal(undefined);
        expect(genesis.genesis.length).to.equal(12); // 9 contracts + WETH + AggOracleCommittee proxy & implementation

        const l2 = await bootL2(formatGenesis(addSAFEBytecode(genesis), 'geth'), params.chainID);
        const bridge = await at('AgglayerBridgeL2', base.bridge.address, l2);
        expect(await bridge.gasTokenAddress()).to.equal(params.gasTokenAddress);
        expect(await bridge.WETHToken()).to.equal(wethAddress);
        const weth = await at('TokenWrappedBridgeUpgradeable', wethAddress, l2);
        expect(await weth.symbol()).to.equal('WETH');
        expect(await weth.bridgeAddress()).to.equal(base.bridge.address);

        const ger = await at('AgglayerGERL2', base.ger.address, l2);
        expect(await ger.globalExitRootUpdater()).to.equal(committeeAddress);
        const committee = await at('AggOracleCommittee', committeeAddress, l2);
        expect(await committee.owner()).to.equal(params.aggOracleOwner);
        expect(await committee.proposer()).to.equal(params.aggOracleProposer);
        expect(await committee.threshold()).to.equal(2);
        expect(await committee.getValidatorsCount()).to.equal(2);
    });

    it('uses a custom genesisDeployer', async () => {
        const customDeployer = ethers.getAddress(ethers.dataSlice(ethers.id('custom genesis deployer'), 12));
        const params = buildParams(1003, { genesisDeployer: customDeployer });
        const { genesis, outputAddresses, genesisDeployer } = await createGenesisAnvil(params);
        expect(genesisDeployer).to.equal(customDeployer);

        // the deployer is not in the genesis and the contracts are deployed from it
        const addresses = genesis.genesis.map((obj: any) => obj.address.toLowerCase());
        expect(addresses).to.not.include(customDeployer.toLowerCase());
        expect(outputAddresses[GENESIS_CONTRACT_NAMES.TIMELOCK]).to.equal(
            ethers.getCreateAddress({ from: customDeployer, nonce: 0 }),
        );
        // it is the deployer immutable of the bridge implementation
        const bridgeImplementation = genesis.genesis.find(
            (obj: any) => obj.contractName === GENESIS_CONTRACT_NAMES.SOVEREIGN_BRIDGE_IMPLEMENTATION,
        );
        expect(bridgeImplementation.bytecode.toLowerCase()).to.include(customDeployer.slice(2).toLowerCase());
        expect(bridgeImplementation.bytecode.toLowerCase()).to.not.include(
            DEFAULT_GENESIS_DEPLOYER.slice(2).toLowerCase(),
        );

        // forbidden deployers
        const expectReject = async (overrides: Partial<GenesisAnvilParams>, message: string) => {
            let error: any;
            try {
                await createGenesisAnvil(buildParams(1004, overrides));
            } catch (e) {
                error = e;
            }
            expect(error?.message).to.include(message);
        };
        await expectReject({ genesisDeployer: params.timelockParameters.adminAddress }, 'genesisDeployer');
        await expectReject({ genesisDeployer: base.bridge.address }, 'genesisDeployer');
        await expectReject(
            { genesisDeployer: '0x4e59b44847b379578588920ca78fbf26c0b4956c' },
            'must be an empty account on Anvil',
        );
    });

    it('rejects invalid tool parameters', () => {
        const params = JSON.parse(
            fs.readFileSync(
                path.join(
                    __dirname,
                    '../../tools/createSovereignGenesisAnvil/create-genesis-sovereign-params.json.example',
                ),
                'utf8',
            ),
        );
        expect(() => checkGenesisParameters(params)).to.not.throw();
        expect(() => checkGenesisParameters({ ...params, globalExitRootUpdater: accounts[0] })).to.throw(
            'globalExitRootUpdater should not be set if using aggOracleCommittee',
        );
        expect(() => checkGenesisParameters({ ...params, setTimelockParameters: false })).to.throw(
            'setTimelockParameters must be set to true',
        );
        expect(() => checkGenesisParameters({ ...params, aggOracleThreshold: 3 })).to.throw('aggOracleThreshold');
        expect(() => checkGenesisParameters({ ...params, genesisDeployer: accounts[0] })).to.not.throw();
        expect(() => checkGenesisParameters({ ...params, genesisDeployer: ethers.ZeroAddress })).to.throw(
            'genesisDeployer must be a non-zero address',
        );
        expect(() =>
            checkGenesisParameters({ ...params, genesisDeployer: params.timelockParameters.adminAddress }),
        ).to.throw('genesisDeployer must not be timelockParameters.adminAddress');
        // chainID / rollupID as decimal strings, like in create_rollup_parameters.json
        expect(() => checkGenesisParameters({ ...params, chainID: '2151908', rollupID: '1' })).to.not.throw();
        expect(() => checkGenesisParameters({ ...params, chainID: '0x20d5e4' })).to.throw(
            'chainID must be a positive integer',
        );
        expect(() => checkGenesisParameters({ ...params, chainID: 0 })).to.throw('chainID must be a positive integer');
        expect(() => checkGenesisParameters({ ...params, rollupID: 1.5 })).to.throw(
            'rollupID must be a positive integer',
        );
    });
});
