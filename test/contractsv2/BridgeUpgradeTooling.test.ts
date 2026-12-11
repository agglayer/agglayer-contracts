import { expect } from 'chai';
import hre, { ethers } from 'hardhat';
import { loadFixture, time } from '@nomicfoundation/hardhat-network-helpers';
import { TimelockController } from '../../typechain-types';
import { ProxyAdmin } from '../../typechain-types/@openzeppelin/contracts4/proxy/transparent';
import { getPreviousBridgeFactory } from '../../tools/bridgeCompatibility/previousVersions';
import {
    buildBridgeUpgradeOperation,
    checkDeployedBridgeImplementation,
    checkPreparedBridgeUpgrade,
    preflightBridgeUpgrade,
} from '../../upgrade/upgradeSovereignBridge-v1.2.0/bridgeUpgrade';
import { readGovernanceState } from '../../upgrade/bridgeUpgradeUtils';

async function deployFixture() {
    const [deployer] = await ethers.getSigners();
    const implementation = await (await getPreviousBridgeFactory('AgglayerBridgeL2', deployer)).deploy();
    const admin = (await (
        await ethers.getContractFactory('@openzeppelin/contracts4/proxy/transparent/ProxyAdmin.sol:ProxyAdmin')
    ).deploy()) as unknown as ProxyAdmin;
    const proxy = await (
        await ethers.getContractFactory(
            '@openzeppelin/contracts4/proxy/transparent/TransparentUpgradeableProxy.sol:TransparentUpgradeableProxy',
        )
    ).deploy(implementation.target, admin.target, '0x');
    const timelock = (await (
        await ethers.getContractFactory('@openzeppelin/contracts/governance/TimelockController.sol:TimelockController')
    ).deploy(60, [deployer.address], [deployer.address], deployer.address)) as unknown as TimelockController;
    await admin.transferOwnership(timelock.target);
    const { chainId } = await ethers.provider.getNetwork();
    const parameters = { bridgeL2Address: proxy.target as string, expectedChainId: chainId.toString() };
    return { implementation, admin, proxy, timelock, parameters, deployer };
}

const describeProduction = (hre as any).__SOLIDITY_COVERAGE_RUNNING ? describe.skip : describe;

describeProduction('Sovereign bridge upgrade tooling', () => {
    it('checks the chain, archived bytecode, layout, and real proxy admin without deploying', async () => {
        const { parameters, admin, timelock, implementation, deployer } = await loadFixture(deployFixture);
        const nonce = await ethers.provider.getTransactionCount(deployer.address);
        const preflight = await preflightBridgeUpgrade(parameters);
        expect(preflight.sourceVersion).to.equal('v1.2.0');
        expect(preflight.targetVersion).to.equal('v1.3.0');
        expect(preflight.proxyAdminAddress).to.equal(admin.target);
        expect(preflight.timelockContractAddress).to.equal(timelock.target);
        expect(preflight.previousImplementationAddress).to.equal(implementation.target);
        expect(preflight.timelockDelay).to.equal('60');
        expect(await ethers.provider.getTransactionCount(deployer.address)).to.equal(nonce);
    });

    it('rejects incorrect network, expected version, and insufficient delay', async () => {
        const { parameters } = await loadFixture(deployFixture);
        await expect(preflightBridgeUpgrade({ ...parameters, expectedChainId: 0 })).to.be.rejectedWith(
            'Unexpected chain ID',
        );
        await expect(preflightBridgeUpgrade({ ...parameters, expectedBridgeVersion: 'v1.1.0' })).to.be.rejectedWith(
            'Unexpected bridge version',
        );
        await expect(preflightBridgeUpgrade({ ...parameters, timelockDelay: 0 })).to.be.rejectedWith(
            'below the on-chain minimum',
        );
    });

    it('rejects modified bytecode even if version() still returns v1.2.0', async () => {
        const { implementation, parameters } = await loadFixture(deployFixture);
        const code = ethers.getBytes(await ethers.provider.getCode(implementation.target));
        code[code.length - 3] ^= 1;
        await ethers.provider.send('hardhat_setCode', [implementation.target, ethers.hexlify(code)]);
        await expect(preflightBridgeUpgrade(parameters)).to.be.rejectedWith('does not match any archived');
    });

    it('rejects an implementation whose wrapped token or BridgeLib immutable was replaced', async () => {
        await loadFixture(deployFixture);
        const implementation = await (await ethers.getContractFactory('AgglayerBridgeL2')).deploy();
        const implementationAddress = implementation.target as string;
        const code = await ethers.provider.getCode(implementationAddress);
        // Any contract chosen by the deployer, here a token wrapper deployed outside the bridge constructor
        const fake = await (await ethers.getContractFactory('TokenWrappedBridgeUpgradeable')).deploy();
        const fakeWord = (fake.target as string).toLowerCase().slice(2);
        const replaceWord = async (address: string) => {
            const word = address.toLowerCase().slice(2);
            expect(code.split(word).length).to.equal(2);
            await ethers.provider.send('hardhat_setCode', [implementationAddress, code.replace(word, fakeWord)]);
        };

        await replaceWord(await implementation.getWrappedTokenBridgeImplementation());
        await expect(checkDeployedBridgeImplementation(implementationAddress)).to.be.rejectedWith(
            'wrappedTokenBridgeImplementation is',
        );
        // bridgeLib has several references: replacing a single one is caught as well
        await ethers.provider.send('hardhat_setCode', [implementationAddress, code]);
        const bridgeLibWord = (await implementation.bridgeLib()).toLowerCase().slice(2);
        await ethers.provider.send('hardhat_setCode', [implementationAddress, code.replace(bridgeLibWord, fakeWord)]);
        await expect(checkDeployedBridgeImplementation(implementationAddress)).to.be.rejectedWith(
            'Immutable bridgeLib references disagree',
        );
        await ethers.provider.send('hardhat_setCode', [
            implementationAddress,
            code.split(bridgeLibWord).join(fakeWord),
        ]);
        await expect(checkDeployedBridgeImplementation(implementationAddress)).to.be.rejectedWith('bridgeLib is');
    });

    it('rejects a constructor-deployed contract with other bytecode', async () => {
        await loadFixture(deployFixture);
        const implementation = await (await ethers.getContractFactory('AgglayerBridgeL2')).deploy();
        const wrappedToken = await implementation.getWrappedTokenBridgeImplementation();
        const code = ethers.getBytes(await ethers.provider.getCode(wrappedToken));
        code[code.length - 3] ^= 1;
        await ethers.provider.send('hardhat_setCode', [wrappedToken, ethers.hexlify(code)]);
        await expect(checkDeployedBridgeImplementation(implementation.target as string)).to.be.rejectedWith(
            'TokenWrappedBridgeUpgradeable bytecode mismatch',
        );
    });

    it('accepts only the prepared operation rebuilt from onchain data', async () => {
        const { parameters, admin, deployer } = await loadFixture(deployFixture);
        const preflight = await preflightBridgeUpgrade(parameters);
        const implementation = await (await ethers.getContractFactory('AgglayerBridgeL2')).deploy();
        const operation = buildBridgeUpgradeOperation(preflight, implementation.target as string);
        // Same shape as upgradeSovereignBridge.ts writes it
        const output = JSON.parse(
            JSON.stringify({
                ...preflight,
                ...operation,
                bridgeImplementationAddress: implementation.target,
                inputs: { bridgeL2Address: preflight.bridgeL2Address },
            }),
        );
        await checkPreparedBridgeUpgrade(output);

        // The upgrade plus a ProxyAdmin ownership transfer, in one batch
        const timelockInterface = new ethers.Interface([
            'function scheduleBatch(address[] targets,uint256[] values,bytes[] payloads,bytes32 predecessor,bytes32 salt,uint256 delay)',
        ]);
        const transferOwnership = admin.interface.encodeFunctionData('transferOwnership', [deployer.address]);
        const maliciousSchedule = timelockInterface.encodeFunctionData('scheduleBatch', [
            [admin.target, admin.target],
            [0, 0],
            [operation.decodedScheduleData.data, transferOwnership],
            ethers.ZeroHash,
            preflight.salt,
            preflight.timelockDelay,
        ]);
        await expect(checkPreparedBridgeUpgrade({ ...output, scheduleData: maliciousSchedule })).to.be.rejectedWith(
            'Output scheduleData is not the expected upgrade operation',
        );
        await expect(
            checkPreparedBridgeUpgrade({ ...output, executeData: `${output.executeData}00` }),
        ).to.be.rejectedWith('Output executeData is not the expected upgrade operation');
        await expect(
            checkPreparedBridgeUpgrade({
                ...output,
                decodedScheduleData: { ...output.decodedScheduleData, target: deployer.address },
            }),
        ).to.be.rejectedWith('Output decodedScheduleData is not the expected upgrade operation');
        await expect(
            checkPreparedBridgeUpgrade({ ...output, timelockContractAddress: deployer.address }),
        ).to.be.rejectedWith('Output timelock is not the ProxyAdmin owner');
        // Another implementation changes the rebuilt operation
        await expect(
            checkPreparedBridgeUpgrade({ ...output, bridgeImplementationAddress: deployer.address }),
        ).to.be.rejectedWith('Output operationId is not the expected upgrade operation');
    });

    it('records the governance state a batch must leave unchanged', async () => {
        const { parameters, admin, timelock, deployer } = await loadFixture(deployFixture);
        const [, other] = await ethers.getSigners();
        const read = () =>
            readGovernanceState([parameters.bridgeL2Address], admin.target as string, timelock.target as string, [
                deployer.address,
            ]);
        const before = await read();
        expect(before.proxyAdmins).to.deep.equal([admin.target]);
        expect(before.proxyAdminOwner).to.equal(timelock.target);
        expect(before.minDelay).to.equal('60');
        expect(before.roles[`PROPOSER_ROLE:${deployer.address}`]).to.equal(true);
        expect(await read()).to.deep.equal(before);
        await timelock.grantRole(ethers.id('PROPOSER_ROLE'), timelock.target);
        expect(await read()).to.not.deep.equal(before);
        await timelock.revokeRole(ethers.id('PROPOSER_ROLE'), timelock.target);
        expect(await read()).to.deep.equal(before);
        // A role granted to an account outside the list is not recorded: the list must hold every governance account
        await timelock.grantRole(ethers.id('PROPOSER_ROLE'), other.address);
        expect(await read()).to.deep.equal(before);
    });

    it('verifies the immutable module and executes the generated timelock operation', async () => {
        const { parameters, proxy, timelock, deployer } = await loadFixture(deployFixture);
        const preflight = await preflightBridgeUpgrade(parameters);
        const implementation = await (await ethers.getContractFactory('AgglayerBridgeL2')).deploy();
        const verified = await checkDeployedBridgeImplementation(implementation.target as string);
        expect(await ethers.provider.getCode(verified.moduleAddress)).not.to.equal('0x');
        expect(verified.wrappedTokenBridgeImplementation).to.equal(
            await implementation.getWrappedTokenBridgeImplementation(),
        );
        expect(verified.bridgeLib).to.equal(await implementation.bridgeLib());
        const operation = buildBridgeUpgradeOperation(preflight, implementation.target as string);
        await deployer.sendTransaction({ to: timelock.target, data: operation.scheduleData });
        expect(await timelock.isOperationPending(operation.operationId)).to.equal(true);
        await expect(deployer.sendTransaction({ to: timelock.target, data: operation.executeData })).to.be.reverted;
        await time.increase(60);
        await deployer.sendTransaction({ to: timelock.target, data: operation.executeData });
        expect(await timelock.isOperationDone(operation.operationId)).to.equal(true);
        const bridge = await ethers.getContractAt('AgglayerBridgeL2', proxy.target);
        expect(await bridge.version()).to.equal('v1.3.0');
        await expect(preflightBridgeUpgrade(parameters)).to.be.rejectedWith('Unsupported bridge version: v1.3.0');
    });
});
