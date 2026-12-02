> [!WARNING]
> Since the [Glamsterdam hardfork](https://eips.ethereum.org/EIPS/eip-7773) (already active on Sepolia), the main RPC providers (Tenderly, Infura, publicnode) reject pre-EIP-155 (not replay-protected) transactions.
> The `PolygonZkEVMDeployer` keyless deployment (`2_deployPolygonZKEVMDeployer.ts`) is a pre-EIP-155 transaction, so it needs an RPC that accepts unprotected transactions (`--rpc.allow-unprotected-txs`).

## Requirements

- node version: 14.x
- npm version: 7.x

## Deployment

In project root execute:

```
npm i
cp .env.example .env
```

Fill `.env` with your `MNEMONIC` and `INFURA_PROJECT_ID`
If you want to verify the contracts also fill the `ETHERSCAN_API_KEY`

```
cd deployment
cp deploy_parameters.json.example deploy_parameters.json
```

Fill created `deploy_parameters.json` with appropriate parameters.
See below for more information about the `deploy_parameters.json`

The first step is deploying and verifying the `PolygonZkEVMDeployer`, this will be the factory for deterministic contracts, the address of the contracts will depend on the `salt` and the `initialZkEVMDeployerOwner`

This contract is deployed using a keyless deployment, therefore the gasPrice is hardcoded.
The value is on `100 gweis`, if it's necessary to update it go to `helpers/deployment-helpers.js` and update the `gasPriceKeylessDeployment` constant.
Note that this operation will change all the deterministic address deployed.
The keyless transaction gas limit (`gasLimit`, 10M to fit Amsterdam/EIP-8037 networks) is part of it too: changing it also changes all the deterministic addresses.
The keyless transaction is not replay-protected (pre-EIP-155), so the RPC must accept unprotected transactions (`--rpc.allow-unprotected-txs`); most public Sepolia RPCs reject them.

```
npm run deploy:v2:sepolia
```

To deploy on testnet is necessary a token MATIC contract, therefore, there's another script that previously to the actual deployment, deploys a matic contracts and adds it automatically to the `deploy_parameters.json`

To deploy on testnet use:`deploy:testnet:v2:${network}`

In other cases use fulfill `maticTokenAddress` in the `deploy_parameters.json` and run `deploy:v2:${network}`

```
npm run deploy:testnet:v2:sepolia

```

To verify contracts use `npm run verify:ZkEVM:${network}`

```
npm run verify:upgradeV2:sepolia
```

A new folder will be created with the following name `deployments/${network}_$(date +%s)` with all the output information and the OZ proxy information.

## deploy-parameters.json

- `test`: bool, Indicate if it's a test deployment, which will fund the deployer address with pre minted ether and will give more powers to the deployer address to make easier the flow.
- `timelockAdminAddress`: address, Timelock owner address, able to send start an upgradeability process via timelock
- `minDelayTimelock`: number, Minimum timelock delay,
- `salt`: bytes32, Salt used in `PolygonZkEVMDeployer` to deploy deterministic contracts, such as the PolygonZkEVMBridge
- `initialZkEVMDeployerOwner`: address, Initial owner of the `PolygonZkEVMDeployer`
- `admin`: address, Admin address, can adjust RollupManager parameters or stop the emergency state
- `trustedAggregator`: address, Trusted aggregator address
- `trustedAggregatorTimeout`: uint64, If a sequence is not verified in this timeout everyone can verify it
- `pendingStateTimeout`: uint64, Once a pending state exceeds this timeout it can be consolidated by everyone
- `emergencyCouncilAddress`: address, Emergency council address
- `polTokenAddress`: address, POL token address, only if deploy on testnet can be left blank and will fulfilled by the scripts.
- `zkEVMDeployerAddress`: address, Address of the `PolygonZkEVMDeployer`. Can be left blank, will be fulfilled automatically with the `deploy:v2:sepolia` script.
- `ppVKey`: pessimistic program verification key (AgglayerGateway)
- `ppVKeySelector`: The 4 bytes selector to add to the pessimistic verification keys (AgglayerGateway)
- `realVerifier`: bool, Indicates whether deploy a real verifier or not (AgglayerGateway)
- `multisigRoleAddress`: address, The address that can manage multisig signers and threshold (AgglayerGateway) - optional, defaults to admin
- `signersToAdd`: array, Array of signer objects with addr and url properties (AgglayerGateway) - optional, defaults to []
- `newThreshold`: uint256, Threshold for multisig operations (AgglayerGateway) - optional, defaults to 0

## create_rollup_parameters.json

`4_createRollup.ts` does not create the L2 genesis of the rollup: once the rollup is created, create it with `5_createSovereignGenesis.ts` (see below).

- `trustedSequencerURL`: string, trustedSequencer URL
- `networkName`: string, networkName
- `description`: string, Description of the new rollup type
- `trustedSequencer`: address, trusted sequencer address
- `chainID`: uint64, chainID of the new rollup
- `adminZkEVM`: address, Admin address, can adjust Rollup parameters
- `forkID`: uint64, must be `0` (aggchains have no fork ID)
- `consensusContract`: select between consensus contract. Supported: `["AggchainECDSA", "AggchainFEP"]`. StateTransition (`PolygonZkEVMEtrog`, `PolygonValidiumEtrog`) and `PolygonPessimisticConsensus` rollups can no longer be created since AgglayerManager v2.0.0.
- `gasTokenAddress`: address, Gas token address, empty or address(0) for ether
- `programVKey`: must be bytes32(0) for aggchains.
- `aggchainParams`: mandatory
    - `aggchainManager`: Address that manages all the functionalities related to the aggchain
    - `aggchainManagerPvtKey`: (Optional) Private key for the aggchainManager account. If provided, will be used to sign transactions. If empty, will use deployer.
    - `initParams`: Only mandatory if consensusContract is AggchainFEP
        - `l2BlockTime`: The time between L2 blocks in seconds
        - `rollupConfigHash`: The hash of the chain's rollup configuration
        - `startingOutputRoot`: Init output root
    - `useDefaultVkeys`: Whether to use default verification keys from AgglayerGateway
    - `useDefaultSigners`: Whether to use default signers from AgglayerGateway
        - `startingBlockNumber`: The number of the first L2 block
        - `startingTimestamp`: The timestamp of the first L2 block
        - `submissionInterval`: The minimum interval in L2 blocks at which checkpoints must be submitted
        - `aggchainManager`: Address that manages all the functionalities related to the aggchain
        - `optimisticModeManager`: Address that can trigger the optimistic mode
        - `aggregationVkey`: The verification key of the aggregation SP1 program.
        - `rangeVkeyCommitment`: The 32 byte commitment to the BabyBear representation of the verification key of the range SP1 program.
    - `useDefaultGateway`: bool, flag to setup initial values for the owned gateway
    - `ownedAggchainVKey`: bytes32, Initial owned aggchain verification key
    - `initAggchainVKeySelector`: bytes4, Initial aggchain verification key selector
    - `vKeyManager`: address, Initial vKeyManager

### Optional Parameters on both parameters

- `deployerPvtKey`: string, pvtKey of the deployer, overrides the address in `MNEMONIC` of `.env` if exist
- `maxFeePerGas`: string, Set `maxFeePerGas`, must define as well `maxPriorityFeePerGas` to use it
- `maxPriorityFeePerGas`: string, Set `maxPriorityFeePerGas`, must define as well `maxFeePerGas` to use it
- `multiplierGas`: number, Gas multiplier with 3 decimals. If `maxFeePerGas` and `maxPriorityFeePerGas` are set, this will not take effect

## 5_createSovereignGenesis.ts

Creates the sovereign genesis of the rollup created by `4_createRollup.ts`, with [`createSovereignGenesisAnvil`](../../tools/createSovereignGenesisAnvil/README.md) (> **not audited yet**). Anvil >= 1.4.0 (Foundry) must be installed.

```
cp create_genesis_parameters.json.example create_genesis_parameters.json
npx hardhat run deployment/v2/5_createSovereignGenesis.ts --network <network>
```

- `create_genesis_parameters.json`: the `createSovereignGenesisAnvil` parameters (`bridgeManager`, `sovereignWETHAddress`, `sovereignWETHAddressIsNotMintable`, `globalExitRootUpdater`, `globalExitRootRemover`, `emergencyBridgePauser`, `emergencyBridgeUnpauser`, `proxiedTokensManager`, `setPreMintAccounts`, `preMintAccounts`, `setTimelockParameters`, `timelockParameters`, `useAggOracleCommittee`, AggOracleCommittee parameters, optional `genesisDeployer`, `anvilPort`, `formatGenesis`)
- Taken from the deployment (any value in `create_genesis_parameters.json` is overwritten):
    - `rollupManagerAddress`: `deploy_output.json`
    - `chainID`: `create_rollup_parameters.json`
    - `rollupID`, `gasTokenAddress`: `create_rollup_output_*.json` (there must be only one)
    - genesis base: `genesis.json` (`1_createGenesis.ts`)
- Outputs: `genesis_sovereign.json` (genesis) and `create_genesis_output.json` (parameters, contract addresses)

## Notes

- Since there are deterministic address you cannot deploy twice on the same network using the same `salt` and `initialZkEVMDeployerOwner`. Changing one of them is enough to make a new deployment.
- It's mandatory to delete the `.openzeppelin` upgradeability information in order to make a new deployment
- `genesis.json` has been generated using the tool: `1_createGenesis`, this script depends on the `deploy_parameters` as well.
