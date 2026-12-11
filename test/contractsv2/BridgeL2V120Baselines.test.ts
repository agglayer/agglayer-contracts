/* eslint-disable no-restricted-syntax, no-await-in-loop */
import { expect } from 'chai';
import hre, { ethers, run } from 'hardhat';
import { time } from '@nomicfoundation/hardhat-network-helpers';
import {
    TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD,
    TASK_COMPILE_SOLIDITY_RUN_SOLC,
    TASK_COMPILE_SOLIDITY_RUN_SOLCJS,
} from 'hardhat/builtin-tasks/task-names';
import baselineV1220 from '../../upgrade/previousVersions/bridge/snapshots/AgglayerBridgeL2.v1.2.0-v12.2.0.json';
import baselineFromEtrog from '../../upgrade/previousVersions/bridge/snapshots/AgglayerBridgeL2FromEtrog.v1.2.0.json';
import {
    ACCEPTED_BASELINES,
    TARGET_BRIDGE_VERSION,
    buildBridgeUpgradeOperation,
    checkBridgeArtifacts,
    preflightBridgeUpgrade,
} from '../../upgrade/upgradeSovereignBridge-v1.2.0/bridgeUpgrade';

// Deploy `snapshot` behind an OZ v4 transparent proxy whose ProxyAdmin is owned by a timelock
async function deployProxiedBuild(snapshot: { abi: any[]; bytecode: string }) {
    const [deployer] = await ethers.getSigners();
    const implementation = await new ethers.ContractFactory(snapshot.abi, snapshot.bytecode, deployer).deploy();
    const admin = await (
        await ethers.getContractFactory('@openzeppelin/contracts4/proxy/transparent/ProxyAdmin.sol:ProxyAdmin')
    ).deploy();
    const proxy = await (
        await ethers.getContractFactory(
            '@openzeppelin/contracts4/proxy/transparent/TransparentUpgradeableProxy.sol:TransparentUpgradeableProxy',
        )
    ).deploy(implementation.target, admin.target, '0x');
    const timelock = await (
        await ethers.getContractFactory('@openzeppelin/contracts/governance/TimelockController.sol:TimelockController')
    ).deploy(60, [deployer.address], [deployer.address], deployer.address);
    await (admin as any).transferOwnership(timelock.target);
    const { chainId } = await ethers.provider.getNetwork();
    return {
        deployer,
        implementation,
        timelock,
        parameters: { bridgeL2Address: proxy.target as string, expectedChainId: chainId.toString() },
    };
}

const describeProduction = (hre as any).__SOLIDITY_COVERAGE_RUNNING ? describe.skip : describe;

describeProduction('Sovereign bridge upgrade: accepted v1.2.0 builds', () => {
    it('archives reproducible builds', async () => {
        for (const snapshot of [baselineV1220, baselineFromEtrog]) {
            const solcBuild = await run(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD, {
                solcVersion: snapshot.solcVersion,
                quiet: true,
            });
            expect(solcBuild.longVersion).to.equal(snapshot.solcLongVersion);
            const output = await run(
                solcBuild.isSolcJs ? TASK_COMPILE_SOLIDITY_RUN_SOLCJS : TASK_COMPILE_SOLIDITY_RUN_SOLC,
                solcBuild.isSolcJs
                    ? { input: snapshot.input, solcJsPath: solcBuild.compilerPath }
                    : { input: snapshot.input, solcPath: solcBuild.compilerPath, solcVersion: snapshot.solcVersion },
            );
            expect((output.errors ?? []).filter((error: any) => error.severity === 'error')).to.deep.equal([]);
            const compiled = output.contracts[snapshot.sourceName][snapshot.contractName];
            expect(`0x${compiled.evm.bytecode.object}`).to.equal(snapshot.bytecode);
            expect(`0x${compiled.evm.deployedBytecode.object}`).to.equal(snapshot.deployedBytecode);
            expect(compiled.evm.deployedBytecode.immutableReferences).to.deep.equal(snapshot.immutableReferences);
            expect(compiled.abi).to.deep.equal(snapshot.abi);
            expect(compiled.storageLayout).to.deep.equal(snapshot.storageLayout);
        }
        expect(baselineV1220.input.settings.optimizer).to.deep.equal({ enabled: true, runs: 10 });
        expect(baselineFromEtrog.input.settings.optimizer).to.deep.equal({ enabled: true, runs: 9 });
    });

    it('accepts three distinct builds of v1.2.0, all with a layout compatible with v1.3.0', async () => {
        expect(ACCEPTED_BASELINES).to.have.length(3);
        expect(new Set(ACCEPTED_BASELINES.map((accepted) => accepted.version))).to.deep.equal(new Set(['v1.2.0']));
        expect(new Set(ACCEPTED_BASELINES.map((accepted) => accepted.deployedBytecode)).size).to.equal(3);
        // checkBridgeArtifacts asserts every accepted layout against the new bridge
        await checkBridgeArtifacts();
    });

    for (const accepted of ACCEPTED_BASELINES) {
        it(`prepares and executes the upgrade from ${accepted.name}`, async () => {
            const { deployer, implementation, timelock, parameters } = await deployProxiedBuild(accepted as any);
            const preflight = await preflightBridgeUpgrade(parameters);
            expect(preflight.previousBuild).to.equal(accepted.name);
            expect(preflight.previousImplementationAddress).to.equal(implementation.target);
            expect(preflight.sourceVersion).to.equal('v1.2.0');

            const newImplementation = await (await ethers.getContractFactory('AgglayerBridgeL2')).deploy();
            const operation = buildBridgeUpgradeOperation(preflight, newImplementation.target as string);
            await (await deployer.sendTransaction({ to: timelock.target, data: operation.scheduleData })).wait();
            await time.increase(61);
            await (await deployer.sendTransaction({ to: timelock.target, data: operation.executeData })).wait();
            const bridge = new ethers.Contract(
                parameters.bridgeL2Address,
                ['function version() view returns (string)'],
                ethers.provider,
            );
            expect(await bridge.version()).to.equal(TARGET_BRIDGE_VERSION);
        });
    }
});
