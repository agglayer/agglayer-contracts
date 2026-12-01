import { ethers } from 'ethers';

/**
 * Keccak merkle tree of the bridge (local / rollup exit trees), same as the `MTBridge` of zkevm-commonjs
 */

/**
 * Calculate the zero hashes of every level of the tree
 * @param height merkle tree height
 * @returns zero hashes, from the leaves level (bytes32(0)) to the level below the root
 */
export function generateZeroHashes(height: number): string[] {
    const zeroHashes = [ethers.ZeroHash];
    for (let i = 1; i < height; i++) {
        zeroHashes.push(ethers.solidityPackedKeccak256(['bytes32', 'bytes32'], [zeroHashes[i - 1], zeroHashes[i - 1]]));
    }
    return zeroHashes;
}

/**
 * Verify a merkle proof
 * @param leaf leaf value
 * @param smtProof siblings, from the leaves level up
 * @param index leaf index
 * @param root merkle root
 * @returns whether the proof is valid
 */
export function verifyMerkleProof(leaf: string, smtProof: string[], index: number | bigint, root: string): boolean {
    let value = leaf;
    for (let i = 0; i < smtProof.length; i++) {
        if (Math.floor(Number(index) / 2 ** i) % 2 !== 0) {
            value = ethers.solidityPackedKeccak256(['bytes32', 'bytes32'], [smtProof[i], value]);
        } else {
            value = ethers.solidityPackedKeccak256(['bytes32', 'bytes32'], [value, smtProof[i]]);
        }
    }
    return value === root;
}

/**
 * Calculate the leaf value of a bridge
 * @param leafType leaf type (0: asset, 1: message)
 * @param originNetwork origin network
 * @param originAddress origin token address
 * @param destinationNetwork destination network
 * @param destinationAddress destination address
 * @param amount amount
 * @param metadataHash hash of the metadata
 * @returns leaf value
 */
export function getLeafValue(
    leafType: any,
    originNetwork: any,
    originAddress: any,
    destinationNetwork: any,
    destinationAddress: any,
    amount: any,
    metadataHash: any,
): string {
    return ethers.solidityPackedKeccak256(
        ['uint8', 'uint32', 'address', 'uint32', 'address', 'uint256', 'bytes32'],
        [leafType, originNetwork, originAddress, destinationNetwork, destinationAddress, amount, metadataHash],
    );
}

export class MTBridge {
    height: number;

    zeroHashes: string[];

    tree: string[][];

    dirty: boolean;

    constructor(height: number) {
        if (height <= 1) {
            throw new Error('MT height is not greater than 1');
        }
        this.height = height;
        this.zeroHashes = generateZeroHashes(height);
        this.tree = [];
        for (let i = 0; i <= height; i++) {
            this.tree.push([]);
        }
        this.dirty = false;
    }

    add(leaf: string) {
        this.dirty = true;
        this.tree[0].push(leaf);
    }

    calcBranches() {
        for (let i = 0; i < this.height; i++) {
            const parent = this.tree[i + 1];
            const child = this.tree[i];
            for (let j = 0; j < child.length; j += 2) {
                const leftNode = child[j];
                const rightNode = j + 1 < child.length ? child[j + 1] : this.zeroHashes[i];
                parent[j / 2] = ethers.solidityPackedKeccak256(['bytes32', 'bytes32'], [leftNode, rightNode]);
            }
        }
        this.dirty = false;
    }

    getProofTreeByIndex(index: number | bigint): string[] {
        if (this.dirty) this.calcBranches();
        const proof = [];
        let currentIndex = Number(index);
        for (let i = 0; i < this.height; i++) {
            currentIndex = currentIndex % 2 === 1 ? currentIndex - 1 : currentIndex + 1;
            if (currentIndex < this.tree[i].length) proof.push(this.tree[i][currentIndex]);
            else proof.push(this.zeroHashes[i]);
            currentIndex = Math.floor(currentIndex / 2);
        }
        return proof;
    }

    getProofTreeByValue(value: string): string[] {
        return this.getProofTreeByIndex(this.tree[0].indexOf(value));
    }

    getRoot(): string {
        if (this.tree[0][0] === undefined) {
            // No leaves in the tree: root with all the leaves set to 0
            return ethers.solidityPackedKeccak256(
                ['bytes32', 'bytes32'],
                [this.zeroHashes[this.height - 1], this.zeroHashes[this.height - 1]],
            );
        }
        if (this.dirty) this.calcBranches();
        return this.tree[this.height][0];
    }
}

/// Same shape as the `mtBridgeUtils` export of zkevm-commonjs
export const mtBridgeUtils = { generateZeroHashes, verifyMerkleProof, getLeafValue };
