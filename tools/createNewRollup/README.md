# Create new Rollup
Script to call `createNewRollup` function.
-  It does not create the genesis of sovereign (vanilla client) chains: once the rollup is created, create it with [`createSovereignGenesisAnvil`](../createSovereignGenesisAnvil/README.md)

## Setup
- install packages
```
npm i
```

- Set env variables
````
cp .env.example .env
````

Fill `.env` with your `INFURA_PROJECT_ID` and `ETHERSCAN_API_KEY`

-   Copy configuration files:
```
cp ./tools/createNewRollup/create_new_rollup.json.example ./tools/createNewRollup/create_new_rollup.json
```

-  Set your parameters -> create_new_rollup.json
    - `type`: Specify the type of rollup creation, only available:
        - `EOA`: If creating the rollup from a wallet, the script will execute the creation of the rollup on the specified network
        - `Multisig`: If creating the rollup from a multisig, the script will output the calldata of the transaction to execute for creating the rollup
        - `Timelock`: If creating the rollup through a timelock, the script will output the execute and schedule data to send to the timelock contract
    -   `trustedSequencerURL`: Sequencer URL of the new created rollup
    -   `networkName`: Network name of the new created rollup
    -   `trustedSequencer`: Sequencer address of the new created rollup
    -   `chainID`: ChainID of the rollup, must be a new one, can not have more than 32 bits
    -   `rollupAdminAddress`: Admin address of the new created rollup
    -   `consensusContractName`: select between aggchain contracts. Supported: `["AggchainECDSAMultisig", "AggchainFEP"]`. This is the name of the consensus of the rollupType of the rollup to be created. StateTransition (`PolygonZkEVMEtrog`, `PolygonValidiumEtrog`) and `PolygonPessimisticConsensus` rollups can no longer be created (AgglayerManager v2.0.0)
    -   `gasTokenAddress`: Address of the native gas token of the rollup, zero if ether
    -   `deployerPvtKey`: Not mandatory, used to deploy from specific wallet
    -   `maxFeePerGas(optional)`: string, Set `maxFeePerGas`, must define as well `maxPriorityFeePerGas` to use it
    -   `maxPriorityFeePerGas(optional)`: string, Set `maxPriorityFeePerGas`, must define as well `maxFeePerGas` to use it
    -   `multiplierGas(optional)`: number, Gas multiplier with 3 decimals. If `maxFeePerGas` and `maxPriorityFeePerGas` are set, this will not take effect
    - `timelockDelay(optional)`: timelock delay, only required on timelock type
    - `timelockSalt(optional)`: timelock salt, only required on timelock type
    -   `rollupManagerAddress`: Address of deployed rollupManager contract
    -   `rollupTypeId`: The id of the rollup type of the rollup to deploy. It must be an ALGateway rollup type. WARNING: the type must match with the `consensusContractName`. Example: if the type is AggchainFEP, the contract name has to be `AggchainFEP`
    -   `isVanillaClient`: Flag for vanilla/sovereign clients handling. If `false` and the consensus is `AggchainECDSAMultisig`, the bridge initialization batch is added to the output
    - `aggchainParams`:
        -   `aggchainManager`: Address that manages all the functionalities related to the aggchain

-  Run tool:
```
npx hardhat run ./tools/createNewRollup/createNewRollup.ts --network <network>
```

### More Info
- All commands are done from root repository
- The output files will be saved at `./tools/createNewRollup/create_new_rollup_output_{type}_{date}.json`
- If the script fails, check the logs, most of the errors are handled and are auto explanatory