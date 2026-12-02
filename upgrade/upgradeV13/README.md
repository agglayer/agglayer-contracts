# Upgrade V13 - L1 contracts

Upgrades the L1 contracts from SC v12 to SC v13 with one timelock batch.

| Contract                | From   | To     | How                                                  |
| ----------------------- | ------ | ------ | ---------------------------------------------------- |
| `AgglayerManager`       | v1.0.0 | v2.0.0 | `ProxyAdmin.upgrade` (no initializer)                |
| `AgglayerBridge`        | v1.1.0 | v1.1.1 | `ProxyAdmin.upgrade` (no initializer)                |
| `AggchainFEP` rollups   | v3.0.0 | v3.1.0 | new rollup type + `updateRollup` (no initializer)    |
| `AggchainECDSAMultisig` | v1.0.0 | v1.0.0 | new rollup type for new chains, rollups not upgraded |

`AgglayerGER` and `AgglayerGateway` only have comment changes in SC v13, so they are not upgraded.

## What changes

- **AgglayerManager v2.0.0**: StateTransition rollups can no longer sequence nor verify batches (only roll back and `initMigration` to ALGateway), the Pessimistic verifier path is removed and the initializer is removed (the proxy stays at initialized version 5).
- **AgglayerBridge v1.1.1**: `nonReentrant` on `bridgeMessageWETH`. Same ABI and storage layout as v1.1.0.
- **AggchainFEP v3.1.0**: the legacy admin functions (`setTrustedSequencer`, `setTrustedSequencerURL`, `transferAdminRole`) are now restricted to the `aggchainManager`. `upgradeFromPreviousFEP` and `initializeFromLegacyConsensus` are removed, so only v3.0.0 proxies (initialized version 3) or not initialized proxies can be upgraded.
- **AggchainECDSAMultisig**: emits `AddAggchainVKey` for the initial owned key on initialization. No functional change for running chains, so only a new rollup type is added.

## Batch

1. `ProxyAdmin.upgrade(AgglayerManager, newImplementation)`
2. `ProxyAdmin.upgrade(AgglayerBridge, newImplementation)`
3. `AgglayerManager.addNewRollupType(AggchainFEP v3.1.0, ALGateway)`
4. `AgglayerManager.addNewRollupType(AggchainECDSAMultisig, ALGateway)`
5. `AgglayerManager.updateRollup(rollup, newFEPRollupType, 0x)` for every AggchainFEP rollup

## Checks done by the script

- Current versions: AgglayerManager v1.0.0, AgglayerBridge v1.1.0, every AggchainFEP rollup v3.0.0 with initialized version 3 or 0.
- Both proxies share the ProxyAdmin, owned by the timelock, and the timelock holds `ADD_ROLLUP_TYPE_ROLE` and `UPDATE_ROLLUP_ROLE`.
- Timelock delay not below the timelock min delay.
- Storage layouts: AgglayerManager against `AgglayerManagerV12` (`contracts/previousVersions/v12`) with the OpenZeppelin upgrades validation; AgglayerBridge ABI and layout against the frozen v1.1.0 snapshot (`upgrade/previousVersions/bridge/snapshots/AgglayerBridge.v1.1.0.json`).
- Fails if there are Pessimistic rollups (they can no longer be verified), unless `allowPessimisticRollups` is set. Warns about StateTransition rollups.
- Versions of the deployed implementations.

## Usage

```bash
cp ./upgrade/upgradeV13/upgrade_parameters.json.example ./upgrade/upgradeV13/upgrade_parameters.json
npx hardhat run ./upgrade/upgradeV13/upgradeV13.ts --network mainnet
```

The deployer comes from `deployerPvtKey`, `DEPLOYER_PRIVATE_KEY` or the `MNEMONIC` in `.env`. The script deploys and verifies on Etherscan:

- AgglayerManager, AgglayerBridge, AggchainFEP and AggchainECDSAMultisig implementations
- TokenWrappedBridgeUpgradeable and BridgeLib (deployed by the bridge implementation constructor)

It writes `upgrade_output.json` with `scheduleData` / `executeData` for the timelock, the batch ID, the deployed addresses, the new rollup type IDs, the upgraded AggchainFEP rollups and the decoded batch.

### Parameters

- `rollupManagerAddress` (mandatory): AgglayerManager proxy. The bridge, GER, gateway, ProxyAdmin and timelock are read from it.
- `timelockDelay`: defaults to the timelock min delay. Can't be lower.
- `timelockSalt`: defaults to `0x00…00`.
- `allowPessimisticRollups`: defaults to `false`.
- `maxFeePerGas`, `maxPriorityFeePerGas`, `multiplierGas`: optional gas settings.
- `forkParams.rpc`, `forkParams.blockNumber`: only for the shadow fork test.

## Shadow fork test

```bash
FORK_RPC=<archive rpc> npx hardhat test upgrade/upgradeV13/test/shadowForkUpgradeV13.test.ts
```

It forks `forkParams.rpc` (or `FORK_RPC`) at `forkParams.blockNumber`, runs the script on the fork, grants the proposer and executor roles to a test account by impersonating the timelock, schedules the batch, checks that it can't be executed before the delay, executes it, and checks:

- implementations and versions of AgglayerManager, AgglayerBridge and the AggchainFEP rollups
- AgglayerManager state: addresses, emergency state, rollup exit root, every rollup data (only `rollupTypeID` changes for the AggchainFEP rollups), every existing rollup type, the two new rollup types
- AgglayerBridge state: network ID, deposit count, root, GER, rollup manager, gas token, WETH, proxied tokens manager, claimed bitmap, balance
- AggchainFEP state: managers, trusted sequencer, op-succinct config, outputs, signers and threshold (not initialized rollups stay not initialized)
- a `bridgeAsset` after the upgrade updates the bridge and the GER

The test is skipped when `upgrade_parameters.json` does not exist.

Results (2026-12-02):

| Network         | Block      | Rollups | AggchainFEP upgraded    | Batch  | Result |
| --------------- | ---------- | ------- | ----------------------- | ------ | ------ |
| Mainnet         | 26,543,341 | 31      | 3 (20, 26, 29)          | 7 ops  | pass   |
| Cardona Sepolia | 12,257,545 | 75      | 10 (71 not initialized) | 14 ops | pass   |
