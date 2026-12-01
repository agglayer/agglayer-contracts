/* eslint-disable no-console */
// WARNING: it uses tools/createSovereignGenesisAnvil, which has NOT been audited yet
import path = require('path');
import fs = require('fs');

import { main as createSovereignGenesisAnvil } from '../../tools/createSovereignGenesisAnvil/create-sovereign-genesis-anvil';

/**
 * Create the sovereign genesis of the rollup created by 4_createRollup.ts, with tools/createSovereignGenesisAnvil
 * Inputs (deployment/v2):
 *   - create_genesis_parameters.json: tool parameters (bridge, GER, timelock, premints, AggOracleCommittee...)
 *   - deploy_output.json: rollupManagerAddress
 *   - create_rollup_parameters.json: chainID
 *   - create_rollup_output_*.json (the only one): rollupID, gasTokenAddress
 *   - genesis.json (1_createGenesis.ts): genesis base
 * Outputs (deployment/v2):
 *   - genesis_sovereign.json: sovereign genesis
 *   - create_genesis_output.json: tool output (parameters, contract addresses...)
 */
const pathParameters = path.join(__dirname, './create_genesis_parameters.json');
const pathDeployOutput = path.join(__dirname, './deploy_output.json');
const pathCreateRollupParameters = path.join(__dirname, './create_rollup_parameters.json');
const pathGenesisBase = path.join(__dirname, './genesis.json');
const pathGenesisSovereign = path.join(__dirname, './genesis_sovereign.json');
const pathOutput = path.join(__dirname, './create_genesis_output.json');
const toolDir = path.join(__dirname, '../../tools/createSovereignGenesisAnvil');

const readJson = (filePath: string) => JSON.parse(fs.readFileSync(filePath, 'utf8'));

async function main() {
    const createRollupOutputs = fs
        .readdirSync(__dirname)
        .filter((file) => /^create_rollup_output_.*\.json$/.test(file));
    if (createRollupOutputs.length !== 1) {
        throw new Error(
            `Expected exactly one create_rollup_output_*.json in ${__dirname}, found ${createRollupOutputs.length}`,
        );
    }
    const createRollupOutput = readJson(path.join(__dirname, createRollupOutputs[0]));

    // rollup values are taken from the deployment, the rest from create_genesis_parameters.json
    const params = {
        ...readJson(pathParameters),
        rollupManagerAddress: readJson(pathDeployOutput).polygonRollupManagerAddress,
        chainID: readJson(pathCreateRollupParameters).chainID,
        rollupID: Number(createRollupOutput.rollupID),
        gasTokenAddress: createRollupOutput.gasTokenAddress,
        // output paths are relative to the tool folder
        outputGenesisPath: path.relative(toolDir, pathGenesisSovereign),
        outputPath: path.relative(toolDir, pathOutput),
    };

    await createSovereignGenesisAnvil(params, pathGenesisBase);
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
