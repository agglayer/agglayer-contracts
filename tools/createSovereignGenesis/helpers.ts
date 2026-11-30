/* eslint-disable @typescript-eslint/naming-convention */
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { SUPPORT_BRIDGE_PROXY } from '../../src/constants';

/// Public genesis bases shipped with the tool, in `./genesis-base/<name>.json`
export const PUBLIC_GENESIS_BASES = ['mainnet', 'cardona'];

/**
 * Bridge proxy address of a genesis base
 * @param genesis genesis base file
 * @returns bridge proxy address, undefined if there is none
 */
export function getGenesisBridgeAddress(genesis: { genesis: any[] }): string | undefined {
    return genesis.genesis.find((obj) => SUPPORT_BRIDGE_PROXY.includes(obj.contractName))?.address;
}

/**
 * Select the genesis base:
 * - the public genesis base (mainnet, cardona) whose bridge matches the on-chain bridge address
 * - otherwise, the local `./genesis-base.json`
 * @param bridgeAddress on-chain bridge address of the rollup manager
 * @returns genesis base name, path and content
 */
export function selectGenesisBase(bridgeAddress: string): { name: string; path: string; genesis: { genesis: any[] } } {
    const selected = PUBLIC_GENESIS_BASES.map((name) => {
        const genesisPath = path.join(__dirname, 'genesis-base', `${name}.json`);
        return { name, path: genesisPath, genesis: JSON.parse(fs.readFileSync(genesisPath, 'utf8')) };
    }).find(({ genesis }) => getGenesisBridgeAddress(genesis)?.toLowerCase() === bridgeAddress.toLowerCase());
    if (selected !== undefined) {
        return selected;
    }

    const genesisPath = path.join(__dirname, 'genesis-base.json');
    if (!fs.existsSync(genesisPath)) {
        throw new Error(
            `selectGenesisBase: no public genesis base (${PUBLIC_GENESIS_BASES.join(', ')}) matches the bridge ${bridgeAddress} and ${genesisPath} does not exist`,
        );
    }
    return { name: 'genesis-base.json', path: genesisPath, genesis: JSON.parse(fs.readFileSync(genesisPath, 'utf8')) };
}

/**
 * Format legacy genesis file to geth format
 * @param genesis legacy genesis file
 * @returns Geth genesis format
 */
function _formatGeth(genesis: { genesis: any[] }) {
    return genesis.genesis.reduce((acc, contract) => {
        acc[contract.address] = {};

        if (contract.bytecode !== undefined) {
            acc[contract.address].code = contract.bytecode;
        }

        if (contract.storage !== undefined) {
            acc[contract.address].storage = contract.storage;
        }

        if (contract.balance !== undefined) {
            acc[contract.address].balance = `0x${BigInt(contract.balance).toString(16)}`;
        }

        if (contract.nonce !== undefined) {
            acc[contract.address].nonce = `0x${BigInt(contract.nonce).toString(16)}`;
        }

        return acc;
    }, {});
}

/**
 * Format genesis file to a specific format
 * @param genesis original legacy genesis file
 * @param format Format type
 * @returns new genesis format
 */
export function formatGenesis(genesis: { genesis: any[] }, format: any) {
    switch (format) {
        case 'geth':
            return _formatGeth(genesis);
        default:
            throw new Error(`formatGenesis: unknown format: ${format}`);
    }
}

/**
 * Retrieves the current Git commit hash and repository URL
 * @returns An object containing the commit hash and repository URL, or null if an error occurs
 */
export function getGitInfo(): { commit: string; repo: string } | null {
    try {
        // Get the latest commit hash
        const commit = execSync('git rev-parse HEAD').toString().trim();

        // Get the repository URL
        const repo = execSync('git config --get remote.origin.url').toString().trim();

        return { commit, repo };
    } catch (error) {
        throw new Error(`getGitInfo: ${error}`);
    }
}
