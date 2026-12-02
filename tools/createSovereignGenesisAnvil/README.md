> ⚠️ **Warning:** This code has not been audited yet. It must be audited before a genesis created with it is used in production; until then, use [`createSovereignGenesis`](../createSovereignGenesis/README.md) for production chains.

# Create sovereign genesis (Anvil)

Script to generate the genesis file of a rollup with `SovereignContracts`, aimed at chains run with vanilla clients.
It is an alternative to [`createSovereignGenesis`](../createSovereignGenesis/README.md) that does not use `zkevm-commonjs`: the genesis is the state of a local [Anvil](https://book.getfoundry.sh/anvil/) node where every contract has been deployed and initialized with real transactions.

This script should be run after the rollup is created, so its `rollupID` and the bridge initialization parameters are known.

The script does the following:

- select the genesis base like `createSovereignGenesis`: the public one (`mainnet`, `cardona`) matching the on-chain bridge of `rollupManagerAddress`, otherwise `./tools/createSovereignGenesis/genesis-base.json`
- start a clean Anvil node and deploy:
    - `TimelockController` (OZ v4): `timelockParameters.adminAddress` gets all its roles
    - `ProxyAdmin` (OZ v4), owned by the timelock
    - `AgglayerBridgeL2` implementation (its constructor deploys the `TokenWrapped` implementation, `BridgeLib` and `AgglayerBridgeL2Module`)
    - `AgglayerGERL2` implementation
    - bridge & global exit root manager proxies, **moved to the addresses of the genesis base** (the bridge has the same address as on L1)
    - `AggOracleCommittee` (optional), set as the `globalExitRootUpdater`
- initialize the bridge (which deploys the `WETH` token on gas token chains without `sovereignWETHAddress`) and the global exit root manager
- set the balances: the bridge gets the balance of the genesis base bridge (it holds all the ETH that can be bridged into the L2), then the preminted accounts
- check the deployed state and dump it as the genesis
- add the Safe contracts, like `createSovereignGenesis`

## Differences with `createSovereignGenesis`

- No `zkevm-commonjs`: no zkEVM state root (`root`) in the output, vanilla clients do not use it.
- Only the bridge and global exit root manager proxies keep the genesis base addresses. All the other contracts are new deployments, so their addresses (and the storage slots that depend on them) differ. The legacy genesis base accounts (`PolygonZkEVMDeployer`, `deployer`, `keyless Deployer`) are not included.
- All the transactions are sent by an impersonated address, removed from the genesis: `genesisDeployer` if set, otherwise `DEFAULT_GENESIS_DEPLOYER` in `genesis-anvil.ts` (`0xE69DB8E4286264b75f289bCbDa08ABce32538F66`, nobody holds its key).

## Setup

- install packages

```
npm i
```

- Anvil >= 1.4.0 (Foundry) must be installed

- Set env variables

```
cp .env.example .env
```

Fill `.env` with your `INFURA_PROJECT_ID`

- Copy configuration files:

```
cp ./tools/createSovereignGenesisAnvil/create-genesis-sovereign-params.json.example ./tools/createSovereignGenesisAnvil/create-genesis-sovereign-params.json
```

- Genesis base: selected automatically for mainnet and Cardona. For any other network, copy the genesis base file (see [`createSovereignGenesis`](../createSovereignGenesis/README.md)):

```
cp ./tools/createSovereignGenesis/genesis-base.json.example ./tools/createSovereignGenesis/genesis-base.json
```

- Set your parameters: same as [`createSovereignGenesis`](../createSovereignGenesis/README.md), plus:
    - `anvilPort` (optional): port of the local Anvil node (default `8546`), it must be free
    - `genesisDeployer` (optional): address that deploys and initializes all the contracts (default `0xE69DB8E4286264b75f289bCbDa08ABce32538F66`). It is impersonated, so no key is needed, and it is not in the genesis. It is stored as the `deployer` immutable of the `AgglayerBridgeL2` implementation, so it changes that bytecode and every contract address derived from it. It must not be the timelock admin, the bridge, the GER nor a preminted account

- Run tool:

```
npx hardhat run ./tools/createSovereignGenesisAnvil/create-sovereign-genesis-anvil.ts --network sepolia
```

### More Info

- All commands are done from root repository
- The output files are:
    - `genesis-rollupID-${rollupID}__${timestamp}`: genesis file
    - `output-rollupID-${rollupID}__${timestamp}`: input parameters, gas token information, genesis base, contract addresses and network used
- outputs are saved in the tool folder: `./tools/createSovereignGenesisAnvil`
- Tests: `test/src/sovereign-genesis-anvil.test.ts` creates genesis files, boots an L2 from them on Anvil and checks it
