import { expect } from 'chai';
import hre, { ethers } from 'hardhat';
import { implementationsToVerify, verifyImplementations } from '../../upgrade/upgradeV13/upgradeV13';

describe('upgradeV13: Etherscan verification', () => {
    it('verifies every implementation with its constructor arguments', async () => {
        const address = () => ethers.Wallet.createRandom().address;
        const deployed = {
            rollupManagerImplementation: address(),
            bridgeImplementation: address(),
            aggchainFEPImplementation: address(),
            aggchainECDSAMultisigImplementation: address(),
            wrappedTokenBridgeImplementation: address(),
            bridgeLib: address(),
        };
        const managerConstructorArgs = [address(), address(), address(), address()];
        const aggchainArgs = [address(), address(), address(), address(), address()];
        const implementations = implementationsToVerify(deployed, managerConstructorArgs, aggchainArgs);
        expect(implementations.map(([name]) => name)).to.deep.equal([
            'AgglayerManager',
            'AgglayerBridge',
            'AggchainFEP',
            'AggchainECDSAMultisig',
            'TokenWrappedBridgeUpgradeable',
            'BridgeLib',
        ]);

        // Record what reaches the hardhat-verify subtask instead of calling Etherscan
        const calls: { address: string; constructorArguments: unknown }[] = [];
        const task = hre.tasks['verify:verify'];
        const originalAction = task.action;
        task.setAction(async ({ address: verified, constructorArguments }: any) => {
            calls.push({ address: verified, constructorArguments });
        });
        try {
            const result = await verifyImplementations(implementations, 0);
            expect(Object.values(result)).to.deep.equal(Array(6).fill('OK'));
        } finally {
            task.setAction(originalAction);
        }
        expect(calls).to.deep.equal([
            { address: deployed.rollupManagerImplementation, constructorArguments: managerConstructorArgs },
            { address: deployed.bridgeImplementation, constructorArguments: [] },
            { address: deployed.aggchainFEPImplementation, constructorArguments: aggchainArgs },
            { address: deployed.aggchainECDSAMultisigImplementation, constructorArguments: aggchainArgs },
            { address: deployed.wrappedTokenBridgeImplementation, constructorArguments: [] },
            { address: deployed.bridgeLib, constructorArguments: [] },
        ]);
        // every argument list is an array: a function there is what made every verification fail
        calls.forEach(({ constructorArguments }) => expect(Array.isArray(constructorArguments)).to.equal(true));
    });
});
