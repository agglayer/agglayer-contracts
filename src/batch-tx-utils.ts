import { ethers } from 'ethers';

/**
 * Conversions between standard legacy raw transactions and the custom raw transactions of the zkEVM batches (Etrog),
 * same as the `processorUtils` of zkevm-commonjs:
 *   - preEIP155: rlp(nonce, gasPrice, gasLimit, to, value, data) | r | s | v | effectivePercentage
 *   - legacy: rlp(nonce, gasPrice, gasLimit, to, value, data, chainId, 0, 0) | r | s | v | effectivePercentage
 */

export const SIGNATURE_BYTES = 32 + 32 + 1;
export const EFFECTIVE_PERCENTAGE_BYTES = 1;

/**
 * Encode a number as the shortest RLP hex string (0 is '0x')
 * @param num number
 * @returns hex string with an even number of characters
 */
export function toHexStringRlp(num: number | bigint | string): string {
    let numHex;
    if (typeof num === 'string') {
        numHex = num.startsWith('0x') ? num.slice(2) : num;
    } else {
        if (BigInt(num) === 0n) return '0x';
        numHex = BigInt(num).toString(16);
    }
    return numHex.length % 2 === 1 ? `0x0${numHex}` : `0x${numHex}`;
}

/**
 * Convert a custom raw transaction (batch encoding) into a standard legacy raw transaction
 * @param customRawTx custom raw transaction, hex string
 * @returns standard raw transaction
 */
export function customRawTxToRawTx(customRawTx: string): string {
    const signatureCharacters = SIGNATURE_BYTES * 2;
    const effectivePercentageCharacters = EFFECTIVE_PERCENTAGE_BYTES * 2;
    const rlpSignData = customRawTx.slice(0, -(signatureCharacters + effectivePercentageCharacters));
    const signature = ethers.Signature.from(
        `0x${customRawTx.slice(-(signatureCharacters + effectivePercentageCharacters), -effectivePercentageCharacters)}`,
    );

    const txFields = ethers.decodeRlp(rlpSignData) as string[];
    const r = toHexStringRlp(BigInt(signature.r));
    const s = toHexStringRlp(BigInt(signature.s));

    if (txFields[6] === undefined) {
        // preEIP155
        return ethers.encodeRlp([...txFields, toHexStringRlp(signature.v), r, s]);
    }
    // EIP155: v = yParity + chainId * 2 + 35
    const v = toHexStringRlp(BigInt(signature.yParity) + BigInt(txFields[6]) * 2n + 35n);
    return ethers.encodeRlp([...txFields.slice(0, -3), v, r, s]);
}

/**
 * Convert a standard legacy raw transaction into a custom raw transaction (batch encoding)
 * @param rawTx standard raw transaction
 * @param effectivePercentage effective percentage byte (default 'ff')
 * @returns custom raw transaction
 */
export function rawTxToCustomRawTx(rawTx: string, effectivePercentage = 'ff'): string {
    const tx = ethers.Transaction.from(rawTx);
    if (tx.type !== 0 || tx.signature === null) {
        throw new Error('Only signed legacy transactions are supported');
    }

    const fields = [
        toHexStringRlp(tx.nonce),
        toHexStringRlp(tx.gasPrice as bigint),
        toHexStringRlp(tx.gasLimit),
        tx.to === null ? '0x' : tx.to.toLowerCase(),
        toHexStringRlp(tx.value),
        toHexStringRlp(tx.data),
    ];
    if (tx.chainId !== 0n) {
        // EIP155
        fields.push(toHexStringRlp(tx.chainId), '0x', '0x');
    }

    const { r, s, v } = tx.signature;
    return ethers
        .encodeRlp(fields)
        .concat(r.slice(2))
        .concat(s.slice(2))
        .concat(v.toString(16).padStart(2, '0'))
        .concat(effectivePercentage);
}
