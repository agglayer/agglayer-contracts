# Upgrade V13 - L1 contracts

Upgrades the L1 contracts from SC v12 to SC v13 with one timelock batch.

| Contract                | From   | To     | How                                                  |
| ----------------------- | ------ | ------ | ---------------------------------------------------- |
| `AgglayerManager`       | v1.0.0 | v2.0.0 | `ProxyAdmin.upgrade` (no initializer)                |
| `AgglayerBridge`        | v1.1.0 | v1.1.1 | `ProxyAdmin.upgrade` (no initializer)                |
| `AggchainFEP` rollups   | v3.0.0 | v3.1.0 | new rollup type + `updateRollup` (no initializer)    |
| `AggchainECDSAMultisig` | v1.0.0 | v1.1.0 | new rollup type for new chains, rollups not upgraded |

`AgglayerGER` and `AgglayerGateway` only have comment changes in SC v13, so they are not upgraded.

## What changes

- **AgglayerManager v2.0.0**: StateTransition rollups can no longer sequence nor verify batches (only roll back and `initMigration` to ALGateway), the Pessimistic verifier path is removed and the initializer is removed (the proxy stays at initialized version 5).
- **AgglayerBridge v1.1.1**: `nonReentrant` on `bridgeMessageWETH`. Same storage layout as the v1.1.0 deployed on L1.
  - Two builds answer `version() == "v1.1.0"`: the one deployed on every L1 (mainnet, bali, cardona, spec) is the agglayer-contracts v12.1.x release; the v12.2.x build was never deployed on L1.
  - Against the deployed L1 build, v1.1.1 **removes** these external functions (nothing else changes in the ABI):
    - `BRIDGE_VERSION()`: use `version()`
    - `proxiedTokensManager()`: still in storage, not exposed (`pendingProxiedTokensManager()` is)
    - `wrappedTokenBytecodeStorer()`: the `BytecodeStorer` immutable is gone
    - `getLeafValue(uint8,uint32,address,uint32,address,uint256,bytes32)`
    - `verifyMerkleProof(bytes32,bytes32[32],uint32,bytes32)`
    - `calculateRoot(bytes32,bytes32[32],uint32)`
    - `initialize()` (the parameterless one; the bridge is already initialized)
  - Any integration calling them on the L1 bridge reverts after the upgrade.
- **AggchainFEP v3.1.0**: the legacy admin functions (`setTrustedSequencer`, `setTrustedSequencerURL`, `transferAdminRole`) are now restricted to the `aggchainManager`. `upgradeFromPreviousFEP` and `initializeFromLegacyConsensus` are removed, so only v3.0.0 proxies (initialized version 3) or not initialized proxies can be upgraded.
- **AggchainECDSAMultisig v1.1.0**: emits `AddAggchainVKey` for the initial owned key on initialization, and refuses a 0-of-0 multisig: `initialize` and `updateSignersAndThreshold` revert with `InvalidThreshold` when the threshold is 0 (the multisig is the only consensus, so a 0-of-0 set would accept certificates with no signature). Running chains are not upgraded, so only a new rollup type is added.

## Batch

1. `ProxyAdmin.upgrade(AgglayerManager, newImplementation)`
2. `ProxyAdmin.upgrade(AgglayerBridge, newImplementation)`
3. `AgglayerManager.addNewRollupType(AggchainFEP v3.1.0, ALGateway)`
4. `AgglayerManager.addNewRollupType(AggchainECDSAMultisig, ALGateway)`
5. `AgglayerManager.updateRollup(rollup, newFEPRollupType, 0x)` for every AggchainFEP rollup

## Checks done by the script

- Current versions: AgglayerManager v1.0.0, AgglayerBridge v1.1.0, every AggchainFEP rollup v3.0.0 with initialized version 3 or 0.
- The L1 bridge implementation is the archived v1.1.0 L1 build (`upgrade/previousVersions/bridge/snapshots/AgglayerBridge.v1.1.0.l1.json`, compiled from agglayer-contracts v12.1.6): executable bytes must match exactly, immutables excluded. A different metadata hash only logs a warning (spec runs the same code built from other source text).
- Both proxies share the ProxyAdmin, owned by the timelock, and the timelock holds `ADD_ROLLUP_TYPE_ROLE` and `UPDATE_ROLLUP_ROLE`.
- Timelock delay not below the timelock min delay.
- Storage layouts: AgglayerManager against `AgglayerManagerV12` (`contracts/previousVersions/v12`) with the OpenZeppelin upgrades validation; the current AgglayerBridge artifact against the archived v1.1.0 L1 build: compatible storage layout, and an ABI that only removes the functions listed above (`L1_BRIDGE_REMOVED_FUNCTIONS`).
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

### Before executing the batch

> ⚠️ **No other rollup type may be added between running the script and executing the batch.** The new rollup type IDs are predicted from `rollupTypeCount` when the script runs (`+1` AggchainFEP, `+2` AggchainECDSAMultisig) and the `updateRollup` calls use the predicted AggchainFEP ID. Nothing onchain checks it at execution: if any other `addNewRollupType` executes first, the IDs shift and every AggchainFEP rollup is upgraded, with no initializer, to the wrong rollup type. Do not schedule nor execute any other `addNewRollupType` operation until the batch is executed.

Right before `executeBatch`, run:

```bash
npx hardhat run ./upgrade/upgradeV13/checkBeforeExecute.ts --network mainnet
```

It reads `upgrade_output.json` and fails if:

- `executeData` does not hash to `timelockBatchID`, or the batch is not pending (not scheduled, cancelled or already executed)
- the batch does not add the deployed AggchainFEP / AggchainECDSAMultisig implementations, or updates a rollup to a rollup type other than the predicted AggchainFEP one
- the onchain `rollupTypeCount` is no longer the one the IDs were predicted from. Do **not** execute: cancel the batch and run `upgradeV13.ts` again
- another pending timelock operation calls `addNewRollupType` (cancel it, or execute the batch first)
- the batch does not upgrade the bridge to the deployed implementation, its runtime does not match the `AgglayerBridge` Hardhat artifact, or its `wrappedTokenBridgeImplementation` / `bridgeLib` immutables are not the `TokenWrappedBridgeUpgradeable` / `BridgeLib` it created (CREATE nonces 1 and 2) with the runtime of the same build-info. The runtime comparison masks immutables, so they are checked separately: a wrong wrapped token implementation would back every token wrapped after the upgrade

It warns if the timelock delay has not elapsed yet. Optional environment variables: `UPGRADE_OUTPUT_PATH` (defaults to `upgrade/upgradeV13/upgrade_output.json`) and `SCAN_FROM_BLOCK`, the first block scanned for pending timelock operations (defaults to ~30 days before the implementations deployment).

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
- `checkBeforeExecute` passes before execution, and fails when another rollup type was added first or when another pending timelock operation adds one

The test is skipped when `upgrade_parameters.json` does not exist.

Results (2026-12-02):

| Network         | Block      | Rollups | AggchainFEP upgraded    | Batch  | Result |
| --------------- | ---------- | ------- | ----------------------- | ------ | ------ |
| Mainnet         | 26,543,341 | 31      | 3 (20, 26, 29)          | 7 ops  | pass   |
| Cardona Sepolia | 12,257,545 | 75      | 10 (71 not initialized) | 14 ops | pass   |
