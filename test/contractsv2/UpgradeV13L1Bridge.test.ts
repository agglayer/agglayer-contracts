import { expect } from 'chai';
import hre, { artifacts, ethers, run } from 'hardhat';
import {
    TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD,
    TASK_COMPILE_SOLIDITY_RUN_SOLC,
    TASK_COMPILE_SOLIDITY_RUN_SOLCJS,
} from 'hardhat/builtin-tasks/task-names';
import l1Baseline from '../../upgrade/previousVersions/bridge/snapshots/AgglayerBridge.v1.1.0.l1.json';
import {
    checkL1BridgeCompatibility,
    checkL1BridgeImplementation,
    L1_BRIDGE_REMOVED_FUNCTIONS,
} from '../../upgrade/upgradeV13/upgradeV13';
import { getPreviousBridgeFactory } from '../../tools/bridgeCompatibility/previousVersions';

const ERC1967_IMPLEMENTATION_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';

async function currentBridge() {
    const buildInfo = await artifacts.getBuildInfo('contracts/AgglayerBridge.sol:AgglayerBridge');
    const compiled = buildInfo!.output.contracts['contracts/AgglayerBridge.sol'].AgglayerBridge as any;
    return { abi: compiled.abi, storageLayout: compiled.storageLayout };
}

// Point an empty address, used as proxy, to `implementation` through the ERC-1967 slot
async function proxyTo(implementation: string) {
    const proxy = ethers.Wallet.createRandom().address;
    await ethers.provider.send('hardhat_setStorageAt', [
        proxy,
        ERC1967_IMPLEMENTATION_SLOT,
        ethers.zeroPadValue(implementation, 32),
    ]);
    return proxy;
}

const describeProduction = (hre as any).__SOLIDITY_COVERAGE_RUNNING ? describe.skip : describe;

describeProduction('upgradeV13: L1 AgglayerBridge v1.1.0 baseline', () => {
    it('archives a reproducible build of the L1 release', async () => {
        const solcBuild = await run(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD, {
            solcVersion: l1Baseline.solcVersion,
            quiet: true,
        });
        expect(solcBuild.longVersion).to.equal(l1Baseline.solcLongVersion);
        const output = await run(
            solcBuild.isSolcJs ? TASK_COMPILE_SOLIDITY_RUN_SOLCJS : TASK_COMPILE_SOLIDITY_RUN_SOLC,
            solcBuild.isSolcJs
                ? { input: l1Baseline.input, solcJsPath: solcBuild.compilerPath }
                : { input: l1Baseline.input, solcPath: solcBuild.compilerPath, solcVersion: l1Baseline.solcVersion },
        );
        expect((output.errors ?? []).filter((error: any) => error.severity === 'error')).to.deep.equal([]);
        const compiled = output.contracts[l1Baseline.sourceName][l1Baseline.contractName];
        expect(`0x${compiled.evm.bytecode.object}`).to.equal(l1Baseline.bytecode);
        expect(`0x${compiled.evm.deployedBytecode.object}`).to.equal(l1Baseline.deployedBytecode);
        expect(compiled.evm.deployedBytecode.immutableReferences).to.deep.equal(l1Baseline.immutableReferences);
        expect(compiled.abi).to.deep.equal(l1Baseline.abi);
        expect(compiled.storageLayout).to.deep.equal(l1Baseline.storageLayout);
        // the v12.1.x L1 build: optimizer runs 100, shanghai, public BRIDGE_VERSION
        expect(l1Baseline.input.settings.optimizer).to.deep.equal({ enabled: true, runs: 100 });
        expect(l1Baseline.input.settings.evmVersion).to.equal('shanghai');
        expect(l1Baseline.abi.some((entry: any) => entry.name === 'BRIDGE_VERSION')).to.equal(true);
    });

    it('accepts the new bridge: compatible layout, only the declared functions removed', async () => {
        expect(L1_BRIDGE_REMOVED_FUNCTIONS).to.have.length(7);
        checkL1BridgeCompatibility(await currentBridge());
    });

    it('rejects an incompatible layout or an undeclared ABI change', async () => {
        const current = await currentBridge();

        // storage: a new variable inserted before networkID shifts every slot
        const shifted = structuredClone(current.storageLayout);
        const networkID = shifted.storage.find((entry: any) => entry.label === 'networkID');
        networkID.slot = (BigInt(networkID.slot) + 1n).toString();
        expect(() => checkL1BridgeCompatibility({ abi: current.abi, storageLayout: shifted })).to.throw();

        // storage: a variable changes its type
        const retyped = structuredClone(current.storageLayout);
        const gasTokenAddress = retyped.storage.find((entry: any) => entry.label === 'gasTokenAddress');
        gasTokenAddress.type = retyped.storage.find((entry: any) => entry.label === 'networkID').type;
        expect(() => checkL1BridgeCompatibility({ abi: current.abi, storageLayout: retyped })).to.throw();

        // ABI: a function removed that is not declared
        const withoutClaim = current.abi.filter((entry: any) => entry.name !== 'claimAsset');
        expect(() => checkL1BridgeCompatibility({ abi: withoutClaim, storageLayout: current.storageLayout })).to.throw(
            'removes functions other than the declared ones',
        );

        // ABI: a declared function still present
        const withBridgeVersion = [
            ...current.abi,
            l1Baseline.abi.find((entry: any) => entry.name === 'BRIDGE_VERSION'),
        ];
        expect(() =>
            checkL1BridgeCompatibility({ abi: withBridgeVersion, storageLayout: current.storageLayout }),
        ).to.throw('removes functions other than the declared ones');

        // ABI: a new entry
        const withExtra = [...current.abi, { type: 'function', name: 'extra', inputs: [], outputs: [] }];
        expect(() => checkL1BridgeCompatibility({ abi: withExtra, storageLayout: current.storageLayout })).to.throw(
            'adds ABI entries',
        );

        // ABI: same signature, different outputs
        const changed = structuredClone(current.abi);
        changed.find((entry: any) => entry.name === 'networkID').outputs[0].type = 'uint64';
        expect(() => checkL1BridgeCompatibility({ abi: changed, storageLayout: current.storageLayout })).to.throw(
            'changes ABI entries',
        );
    });

    it('checks the L1 implementation against the archived build', async () => {
        const [deployer] = await ethers.getSigners();
        const implementation = await new ethers.ContractFactory(l1Baseline.abi, l1Baseline.bytecode, deployer).deploy();
        const code = await ethers.provider.getCode(implementation.target);

        // the archived build behind the proxy
        expect(await checkL1BridgeImplementation(await proxyTo(implementation.target as string))).to.equal(
            implementation.target,
        );

        // same code, different metadata hash: accepted
        const bytes = ethers.getBytes(code);
        const metadataStart = bytes.length - ((bytes[bytes.length - 2] << 8) + bytes[bytes.length - 1] + 2);
        const otherMetadata = Uint8Array.from(bytes);
        otherMetadata[metadataStart + 10] ^= 0xff;
        const otherMetadataAddress = ethers.Wallet.createRandom().address;
        await ethers.provider.send('hardhat_setCode', [otherMetadataAddress, ethers.hexlify(otherMetadata)]);
        expect(await checkL1BridgeImplementation(await proxyTo(otherMetadataAddress))).to.equal(otherMetadataAddress);

        // one executable byte changed: rejected
        const otherCode = Uint8Array.from(bytes);
        otherCode[100] ^= 0xff;
        const otherCodeAddress = ethers.Wallet.createRandom().address;
        await ethers.provider.send('hardhat_setCode', [otherCodeAddress, ethers.hexlify(otherCode)]);
        await expect(checkL1BridgeImplementation(await proxyTo(otherCodeAddress))).to.be.rejectedWith(
            'is not the archived AgglayerBridge v1.1.0 build',
        );

        // the v12.2.x build of v1.1.0 (never deployed on L1): rejected
        const v122 = await (await getPreviousBridgeFactory('AgglayerBridge', deployer)).deploy();
        await expect(checkL1BridgeImplementation(await proxyTo(v122.target as string))).to.be.rejectedWith(
            'is not the archived AgglayerBridge v1.1.0 build',
        );
    });
});
