# upgrade/

Upgrade scripts for Agglayer contracts. Each subdirectory targets a specific version or component upgrade.

## Current (Active) Upgrade Scripts

| Directory                        | Target                                                                              |
| -------------------------------- | ----------------------------------------------------------------------------------- |
| `upgradeEtrogSovereign/`         | Etrog to Sovereign chain upgrade: bridge L2 + GER L2                                |
| `upgradeGERToSovereign/`         | GER L2 only (`PolygonZkEVMGlobalExitRootL2Pessimistic` -> `AgglayerGERL2`)          |
| `upgradeSovereignBridge-v1.2.0/` | Sovereign bridge v1.2.0 to modular v1.3.0 (L2)                                      |
| `upgradeV13/`                    | L1 SC v12 -> v13: AgglayerManager v2.0.0, AgglayerBridge v1.1.1, AggchainFEP v3.1.0 |

Historical upgrade scripts were removed; check git history or older release tags for them.

## Shared Files

- `utils.ts` -- Shared upgrade utilities
- `arguments.js` -- Scratch file for `hardhat verify --constructor-args` (scripts print the arguments to paste here)
- `bridgeUpgradeUtils.ts`, `bridgeFork.ts` -- Checked proxy/timelock preparation and local fork execution
- `previousVersions/bridge/` -- Frozen Solidity sources and compiler snapshots used by bridge upgrade tests

## Proxy Pattern

Core contracts (AgglayerManager, AgglayerBridge, AgglayerGER, AgglayerGateway) use `PolygonTransparentProxy` (slightly modified OZ transparent proxy).

Chain/aggchain contracts are also deployed as `PolygonTransparentProxy` by AgglayerManager and upgraded via `AgglayerManager.updateRollup()`.

AgglayerTimelock is NOT upgradeable.

## Storage Layout Preservation

Upgradeable contracts inherit legacy storage base contracts to preserve slot positions from previous contracts deployed at the same addresses:

- `LegacyZKEVMStateVariables` -- for AgglayerManager
- `LegacyAgglayerGERBaseStorage` -- for AgglayerGER

Storage layouts can be inspected:

- `forge inspect <ContractName> storage`
- `sh storage-layout.sh` (output: `docs/storage_layout.txt`)

## Notes

- The bridge shared-storage refactor preserves the L1 layout. The L1 bridge is upgraded to v1.1.1 (`nonReentrant` on `bridgeMessageWETH`) by `upgradeV13/`
- L2 sovereign chain contract upgrades use the active scripts listed above
- Upgrades go through the AgglayerTimelock (3 days delay on mainnet, 0 during emergency)
