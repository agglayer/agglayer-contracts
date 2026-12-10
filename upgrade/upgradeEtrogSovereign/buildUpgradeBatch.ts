import { ethers } from 'hardhat';
import { genTimelockOperation, genTimelockBatchOperation } from '../utils';

export interface EtrogUpgradeBatchParams {
    proxyAdminAddress: string;
    bridgeL2Address: string;
    gerL2Address: string;
    bridgeImplementationAddress: string;
    gerImplementationAddress: string;
    bridgeInitParams: {
        bridgeManager: string;
        emergencyBridgePauserAddress: string;
        emergencyBridgeUnpauserAddress: string;
        proxiedTokensManagerAddress: string;
    };
    gerInitParams: {
        globalExitRootUpdater: string;
        globalExitRootRemover: string;
    };
    tokenAddresses: string[];
    initNativeSupply: string;
    salt: string;
    timelockDelay: bigint | number | string;
}

/**
 * Build the timelock batch of the Etrog to sovereign upgrade: `ProxyAdmin.upgradeAndCall` of the bridge
 * (`initializeFromEtrog`) and of the GER (`initialize`). Used by upgradeEtrogToSovereign.ts to write the output and by
 * the shadow fork test to rebuild it and require byte equality with the output.
 * @param params batch parameters
 */
export async function buildEtrogUpgradeBatch(params: EtrogUpgradeBatchParams) {
    const proxyAdminInterface = (
        await ethers.getContractFactory('@openzeppelin/contracts4/proxy/transparent/ProxyAdmin.sol:ProxyAdmin')
    ).interface;
    const bridgeInterface = (await ethers.getContractFactory('AgglayerBridgeL2FromEtrog')).interface;
    const gerInterface = (await ethers.getContractFactory('AgglayerGERL2')).interface;
    const timelockInterface = (await ethers.getContractFactory('PolygonZkEVMTimelock')).interface;
    const { bridgeInitParams, gerInitParams, salt } = params;

    const operationBridge = genTimelockOperation(
        params.proxyAdminAddress,
        0, // value
        proxyAdminInterface.encodeFunctionData('upgradeAndCall', [
            params.bridgeL2Address,
            params.bridgeImplementationAddress,
            bridgeInterface.encodeFunctionData(
                'initializeFromEtrog(address,address,address,address,address[],uint128)',
                [
                    bridgeInitParams.bridgeManager,
                    bridgeInitParams.emergencyBridgePauserAddress,
                    bridgeInitParams.emergencyBridgeUnpauserAddress,
                    bridgeInitParams.proxiedTokensManagerAddress,
                    params.tokenAddresses,
                    params.initNativeSupply,
                ],
            ),
        ]), // data
        ethers.ZeroHash, // predecessor
        salt, // salt
    );
    const operationGER = genTimelockOperation(
        params.proxyAdminAddress,
        0, // value
        proxyAdminInterface.encodeFunctionData('upgradeAndCall', [
            params.gerL2Address,
            params.gerImplementationAddress,
            gerInterface.encodeFunctionData('initialize(address,address)', [
                gerInitParams.globalExitRootUpdater,
                gerInitParams.globalExitRootRemover,
            ]),
        ]), // data
        ethers.ZeroHash, // predecessor
        salt, // salt
    );

    const targets = [operationBridge.target, operationGER.target];
    const values = [operationBridge.value, operationGER.value];
    const datas = [operationBridge.data, operationGER.data];
    const scheduleData = timelockInterface.encodeFunctionData('scheduleBatch', [
        targets,
        values,
        datas,
        ethers.ZeroHash, // predecessor
        salt, // salt
        params.timelockDelay,
    ]);
    const executeData = timelockInterface.encodeFunctionData('executeBatch', [
        targets,
        values,
        datas,
        ethers.ZeroHash, // predecessor
        salt, // salt
    ]);
    const operationId = genTimelockBatchOperation(targets, values, datas, ethers.ZeroHash, salt).id;
    return { scheduleData, executeData, operationId };
}
