import { expect } from 'chai';
import fs from 'fs';
import path from 'path';

import {
    getGenesisBridgeAddress,
    PUBLIC_GENESIS_BASES,
    selectGenesisBase,
} from '../../tools/createSovereignGenesis/helpers';

describe('createSovereignGenesis: genesis base selection', () => {
    const toolDir = path.join(__dirname, '../../tools/createSovereignGenesis');
    const localGenesisBase = path.join(toolDir, 'genesis-base.json');
    // e.g. Bali bridge: its genesis base is not public
    const nonPublicBridge = '0x1348947e282138d8f377b467F7D9c2EB0F335d1f';
    let backup: string | undefined;

    // genesis root of the Etrog rollup types registered on-chain in each AgglayerManager
    const publicBases = {
        mainnet: {
            bridge: '0x2a3DD3EB832aF982ec71669E178424b10Dca2EDe',
            root: '0xe3a7d8bae497945ba8ddc51c69564f60ad4c1a990b9c7bdbd27f7929bfa8f272',
        },
        cardona: {
            bridge: '0x528e26b25a34a4A5d0dbDa1d57D318153d2ED582',
            root: '0xc012c41e4583a2e3b776aff34aea0b4fd235d098484a455956554dbf69b8235e',
        },
    } as { [name: string]: { bridge: string; root: string } };

    before(() => {
        // keep the local genesis-base.json to restore it after the tests
        if (fs.existsSync(localGenesisBase)) {
            backup = fs.readFileSync(localGenesisBase, 'utf8');
        }
    });

    after(() => {
        if (backup !== undefined) {
            fs.writeFileSync(localGenesisBase, backup);
        } else {
            fs.rmSync(localGenesisBase, { force: true });
        }
    });

    it('ships only the public genesis bases', () => {
        expect(PUBLIC_GENESIS_BASES).to.deep.equal(Object.keys(publicBases));
    });

    Object.entries(publicBases).forEach(([name, { bridge, root }]) => {
        it(`selects ${name} from its on-chain bridge address, even if there is a local genesis-base.json`, () => {
            fs.copyFileSync(path.join(toolDir, 'genesis-base.json.example'), localGenesisBase);
            const selected = selectGenesisBase(bridge.toLowerCase());
            expect(selected.name).to.equal(name);
            expect(selected.path).to.equal(path.join(toolDir, 'genesis-base', `${name}.json`));
            expect(getGenesisBridgeAddress(selected.genesis)).to.equal(bridge);
            expect((selected.genesis as any).root).to.equal(root);
        });
    });

    it('uses the local genesis-base.json when no public genesis base matches the bridge', () => {
        fs.copyFileSync(path.join(toolDir, 'genesis-base.json.example'), localGenesisBase);
        const selected = selectGenesisBase(nonPublicBridge);
        expect(selected.name).to.equal('genesis-base.json');
        expect(selected.path).to.equal(localGenesisBase);
        expect(selected.genesis).to.deep.equal(JSON.parse(fs.readFileSync(localGenesisBase, 'utf8')));
    });

    it('fails when no public genesis base matches the bridge and there is no local genesis-base.json', () => {
        fs.rmSync(localGenesisBase, { force: true });
        expect(() => selectGenesisBase(nonPublicBridge)).to.throw('does not exist');
    });
});
