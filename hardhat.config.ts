import 'dotenv/config';
import '@openzeppelin/hardhat-upgrades';
import 'hardhat-dependency-compiler';
import 'hardhat-switch-network';
import '@nomiclabs/hardhat-solhint';
import { HardhatUserConfig } from 'hardhat/config';
import 'solidity-coverage';
import '@typechain/hardhat';
import '@nomicfoundation/hardhat-ethers';
import '@nomicfoundation/hardhat-chai-matchers';
import '@nomicfoundation/hardhat-verify';
import '@nomicfoundation/hardhat-ledger';

// Public Hardhat mnemonic, used when MNEMONIC is not set. Convenient for local tests, but it applies to every network:
// on live networks always set MNEMONIC or LEDGER_ACCOUNT, otherwise txs are signed with publicly known keys
const DEFAULT_MNEMONIC = 'test test test test test test test test test test test junk';
const LEDGER_ACCOUNT = process.env.LEDGER_ACCOUNT ? [process.env.LEDGER_ACCOUNT] : undefined;

const DEFAULT_ACCOUNTS = {
    mnemonic: process.env.MNEMONIC || DEFAULT_MNEMONIC,
    path: "m/44'/60'/0'/0",
    initialIndex: 0,
    count: 20,
};

/** Ledger if LEDGER_ACCOUNT is set, otherwise mnemonic-based accounts. Applied to all networks. */
const accountsConfig = LEDGER_ACCOUNT ? { ledgerAccounts: LEDGER_ACCOUNT } : { accounts: DEFAULT_ACCOUNTS };

/*
 * You need to export an object to set up your config
 * Go to https://hardhat.org/config/ to learn more
 */

/**
 * @type import('hardhat/config').HardhatUserConfig
 */
const config: HardhatUserConfig = {
    typechain: {
        outDir: 'typechain-types',
        target: 'ethers-v6',
    },
    dependencyCompiler: {
        paths: [
            '@openzeppelin/contracts4/token/ERC20/presets/ERC20PresetFixedSupply.sol',
            '@openzeppelin/contracts4/proxy/transparent/ProxyAdmin.sol',
            '@openzeppelin/contracts4/proxy/transparent/TransparentUpgradeableProxy.sol',
            '@openzeppelin/contracts/proxy/transparent/ProxyAdmin.sol',
            '@openzeppelin/contracts/governance/TimelockController.sol',
        ], // ,
        // keep: true
    },
    solidity: {
        compilers: [
            {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 999999,
                    },
                    evmVersion: 'cancun',
                },
            },
            {
                version: '0.8.20',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 999999,
                    },
                    evmVersion: 'shanghai',
                },
            },
            {
                version: '0.8.17',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 999999,
                    },
                },
            },
            {
                version: '0.6.11',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 999999,
                    },
                },
            },
            {
                version: '0.5.16',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 999999,
                    },
                },
            },
            {
                version: '0.5.12',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 999999,
                    },
                },
            },
        ],
        overrides: {
            // Set all contracts on L2 to use 'evmVersion: Shangai' to be compatible with clients not supporting Cancun opcodes
            'contracts/periphery/ClaimCompressor.sol': {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 999999,
                    },
                    evmVersion: 'shanghai',
                    // viaIR: true,
                },
            },
            '@openzeppelin/contracts4/proxy/transparent/ProxyAdmin.sol': {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 999999,
                    },
                    evmVersion: 'shanghai',
                }, // try yul optimizer
            },
            '@openzeppelin/contracts4/proxy/transparent/TransparentUpgradeableProxy.sol': {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 999999,
                    },
                    evmVersion: 'shanghai',
                }, // try yul optimizer
            },
            // L2 genesis timelock: same compiler settings as the previous L2 timelock (PolygonZkEVMTimelock, 0.8.20)
            '@openzeppelin/contracts4/governance/TimelockController.sol': {
                version: '0.8.20',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 999999,
                    },
                    evmVersion: 'shanghai',
                },
            },
            'contracts/AgglayerBridge.sol': {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 100,
                    },
                    evmVersion: 'shanghai',
                },
            },
            'contracts/lib/BytecodeStorer.sol': {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 999,
                    },
                    evmVersion: 'shanghai',
                },
            },
            'contracts/sovereignChains/AgglayerBridgeL2.sol': {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 9, // should have same runs than AgglayerBridge
                    },
                    evmVersion: 'shanghai',
                }, // try yul optimizer
            },
            'contracts/sovereignChains/AgglayerBridgeL2Module.sol': {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 9,
                    },
                    evmVersion: 'shanghai',
                },
            },
            'contracts/sovereignChains/AgglayerBridgeL2FromEtrog.sol': {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 9, // should have same runs than AgglayerBridge
                    },
                    evmVersion: 'shanghai',
                }, // try yul optimizer
            },
            'contracts/LegacyAgglayerGERL2.sol': {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 999999,
                    },
                    evmVersion: 'shanghai',
                }, // try yul optimizer
            },
            'contracts/sovereignChains/AgglayerGERL2.sol': {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 999999,
                    },
                    evmVersion: 'shanghai',
                }, // try yul optimizer
            },
            // low runs to avoid bytecode max size
            'contracts/AgglayerManager.sol': {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 100, // Should have the same optimizations as PolygonTransparentProxy
                    },
                    evmVersion: 'cancun',
                }, // try yul optimizer
            },
            // low runs to avoid bytecode max size
            'contracts/newDeployments/AgglayerManagerNotUpgraded.sol': {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 10, // Should have the same optimizations as PolygonTransparentProxy
                    },
                    evmVersion: 'cancun',
                }, // try yul optimizer
            },
            // low runs to avoid bytecode max size
            'contracts/mocks/AgglayerManagerMock.sol': {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 100, // Should have the same optimizations as PolygonTransparentProxy
                    },
                    evmVersion: 'cancun',
                }, // try yul optimizer
            },
            // Archived v12 AgglayerManager (last version with StateTransition support), same settings as AgglayerManager
            'contracts/previousVersions/v12/AgglayerManagerV12.sol': {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 100,
                    },
                    evmVersion: 'cancun',
                },
            },
            'contracts/previousVersions/v12/AgglayerManagerV12Mock.sol': {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 100,
                    },
                    evmVersion: 'cancun',
                },
            },
            // Should have the same optimizations than the RollupManager to verify
            'contracts/lib/PolygonTransparentProxy.sol': {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 100,
                    },
                    evmVersion: 'cancun',
                }, // try yul optimizer
            },
            'contracts/lib/TokenWrappedBridgeUpgradeable.sol': {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 100,
                    },
                    evmVersion: 'shanghai', // Same evm version than AgglayerBridgeL2
                },
            },
            'contracts/lib/TokenWrappedTransparentProxy.sol': {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 999999,
                    },
                    evmVersion: 'shanghai', // Same evm version than AgglayerBridgeL2
                    metadata: { bytecodeHash: 'none' }, // Get always same bytecode
                }, // try yul optimizer
            },
            'contracts/lib/BridgeLib.sol': {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 100, // Should have the same optimizations than the AgglayerBridge/L2 to verify
                    },
                    evmVersion: 'shanghai',
                }, // try yul optimizer
            },
            'contracts/aggchains/AggchainFEP.sol': {
                version: '0.8.28',
                settings: {
                    optimizer: {
                        enabled: true,
                        runs: 1000,
                    },
                    evmVersion: 'cancun',
                },
            },
            'contracts/mocks/BridgeMessageReceiverMock.sol': {
                version: '0.8.28',
                settings: {
                    viaIR: true,
                },
            },
        },
    },
    networks: {
        mainnet: {
            url: process.env.MAINNET_PROVIDER
                ? process.env.MAINNET_PROVIDER
                : `https://mainnet.infura.io/v3/${process.env.INFURA_PROJECT_ID}`,
            ...accountsConfig,
        },
        sepolia: {
            url: process.env.SEPOLIA_PROVIDER
                ? process.env.SEPOLIA_PROVIDER
                : `https://sepolia.infura.io/v3/${process.env.INFURA_PROJECT_ID}`,
            ...accountsConfig,
        },
        localhost: {
            url: 'http://127.0.0.1:8545',
            ...accountsConfig,
        },
        custom: {
            url: process.env.CUSTOM_PROVIDER ? process.env.CUSTOM_PROVIDER : 'http://127.0.0.1:8545',
            ...accountsConfig,
        },
        hardhat: {
            initialDate: '0',
            allowUnlimitedContractSize: true,
            initialBaseFeePerGas: 0,
            ...accountsConfig,
            chains: {
                747474: {
                    hardforkHistory: {
                        cancun: 0,
                    },
                },
                3443: {
                    hardforkHistory: {
                        cancun: 0,
                    },
                },
            },
        },
        polygonZKEVMTestnet: {
            url: 'https://rpc.cardona.zkevm-rpc.com',
            ...accountsConfig,
        },
        polygonZKEVMMainnet: {
            url: 'https://zkevm-rpc.com',
            ...accountsConfig,
        },
        zkevmDevnet: {
            url: 'http://123:123:123:123:123',
            ...accountsConfig,
        },
        opSepolia: {
            url: 'https://sepolia.optimism.io',
            chainId: 11155420,
            ...accountsConfig,
        },
    },
    gasReporter: {
        enabled: !!process.env.REPORT_GAS,
        outputFile: process.env.REPORT_GAS_FILE ? './gas_report.md' : undefined,
        noColors: !!process.env.REPORT_GAS_FILE,
    },
    etherscan: {
        apiKey: {
            polygonZKEVMTestnet: `${process.env.ETHERSCAN_ZKEVM_API_KEY}`,
            polygonZKEVMMainnet: `${process.env.ETHERSCAN_ZKEVM_API_KEY}`,
            sepolia: `${process.env.ETHERSCAN_API_KEY}`,
            mainnet: `${process.env.ETHERSCAN_API_KEY}`,
            zkevmDevnet: `${process.env.ETHERSCAN_API_KEY}`,
            custom: `${process.env.CUSTOM_ETHERSCAN_API_KEY}`,
            opSepolia: `${process.env.ETHERSCAN_API_KEY}`,
        },
        customChains: [
            {
                network: 'polygonZKEVMMainnet',
                chainId: 1101,
                urls: {
                    apiURL: 'https://api-zkevm.polygonscan.com/api',
                    browserURL: 'https://zkevm.polygonscan.com/',
                },
            },
            {
                network: 'polygonZKEVMTestnet',
                chainId: 2442,
                urls: {
                    apiURL: 'https://api-cardona-zkevm.polygonscan.com/api',
                    browserURL: 'https://cardona-zkevm.polygonscan.com/',
                },
            },
            {
                network: 'zkevmDevnet',
                chainId: 123,
                urls: {
                    apiURL: 'http://123:123:123:123:123/api',
                    browserURL: 'http://123:123:123:123:123',
                },
            },
            {
                network: 'custom',
                chainId: Number(process.env.CUSTOM_CHAIN_ID),
                urls: {
                    apiURL: `${process.env.CUSTOM_API_URL}`,
                    browserURL: `${process.env.CUSTOM_BROWSER_URL}`,
                },
            },
            {
                network: 'opSepolia',
                chainId: 11155420,
                urls: {
                    apiURL: 'https://api.etherscan.io/v2/api?chainid=11155420',
                    browserURL: 'https://sepolia-optimistic.etherscan.io',
                },
            },
            {
                network: 'sepolia',
                chainId: 11155111,
                urls: {
                    apiURL: 'https://api.etherscan.io/v2/api?chainid=11155111',
                    browserURL: 'https://sepolia.etherscan.io',
                },
            },
            {
                network: 'mainnet',
                chainId: 1,
                urls: {
                    apiURL: 'https://api.etherscan.io/v2/api?chainid=1',
                    browserURL: 'https://etherscan.io',
                },
            },
        ],
    },
};

export default config;
