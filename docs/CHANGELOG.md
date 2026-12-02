
## [v13.0.0-rc.1] - 2026-12-02

### 🚨 Breaking Changes
- contracts/AgglayerManager.sol: v1.0.0 -> v2.0.0
- contracts/sovereignChains/AggOracleCommittee.sol: v1.0.0 -> v2.0.0
- New tooling package (v13.0.0-rc.1)

### ✨ New Features
- contracts/sovereignChains/AgglayerBridgeL2.sol: v1.2.0 -> v1.3.0
- contracts/aggchains/AggchainFEP.sol: v3.0.0 -> v3.1.0 // Op L2OO Semantic version

### 📝 Updates / 🐛 Bugfixes
- contracts/AgglayerBridge.sol: v1.1.0 -> v1.1.1

### 📜 Changelog (PRs)
[PR #654](https://github.com/agglayer/agglayer-contracts/pull/654) - feat(upgrade): SC v13 L1 upgrade script (AgglayerManager v2.0.0, AgglayerBridge v1.1.1, AggchainFEP v3.1.0)
[PR #653](https://github.com/agglayer/agglayer-contracts/pull/653) - feat(tools): add createSovereignGenesisAnvil and drop genesis creation from rollup scripts
[PR #652](https://github.com/agglayer/agglayer-contracts/pull/652) - test: run the deploy outpost chain tool in CI
[PR #651](https://github.com/agglayer/agglayer-contracts/pull/651) - chore: remove unused v13 tools and stale npm scripts
[PR #650](https://github.com/agglayer/agglayer-contracts/pull/650) - feat(AggchainBase): emit AddAggchainVKey with the initial owned aggchain vkey
[PR #649](https://github.com/agglayer/agglayer-contracts/pull/649) - ci: remove deleted feature/outposts branch from workflow triggers
[PR #648](https://github.com/agglayer/agglayer-contracts/pull/648) - feat(createSovereignGenesis): select the public mainnet/cardona genesis base automatically
[PR #647](https://github.com/agglayer/agglayer-contracts/pull/647) - refactor(AgglayerManager): remove initializer and use TimelockController in L2 genesis
[PR #646](https://github.com/agglayer/agglayer-contracts/pull/646) - docs: add contributor guidelines and security policy
[PR #645](https://github.com/agglayer/agglayer-contracts/pull/645) - refactor(AgglayerManager): remove hermez prover (StateTransition) sequencing and verification
[PR #644](https://github.com/agglayer/agglayer-contracts/pull/644) - feat(AgglayerBridgeL2): emit DetailedBridgeEvent with tx.origin and msg.sender
[PR #643](https://github.com/agglayer/agglayer-contracts/pull/643) - feat(AgglayerBridgeL2): move L2 management entrypoints to an immutable module to stay under the bytecode limit
[PR #642](https://github.com/agglayer/agglayer-contracts/pull/642) - feat(AgglayerBridgeL2): make bridgeManager a two-step role transfer
[PR #616](https://github.com/agglayer/agglayer-contracts/pull/616) - docs(AgglayerBridgeL2): warn against remapping WETH with circulating supply
[PR #614](https://github.com/agglayer/agglayer-contracts/pull/614) - feat(tools): add verifyRollup tool to verify rollup proxies on Etherscan
[PR #638](https://github.com/agglayer/agglayer-contracts/pull/638) - refactor: remove PolygonPessimisticConsensus support from AgglayerManager
[PR #615](https://github.com/agglayer/agglayer-contracts/pull/615) - docs(deployOutpostChain): document gas token configuration
[PR #641](https://github.com/agglayer/agglayer-contracts/pull/641) - chore(docker): run docker deployments without sudo
[PR #640](https://github.com/agglayer/agglayer-contracts/pull/640) - test: move duplicated helper functions to src/utils
[PR #639](https://github.com/agglayer/agglayer-contracts/pull/639) - chore(docker): merge deploy-docker.sh and deploy-dockerv2.sh
[PR #637](https://github.com/agglayer/agglayer-contracts/pull/637) - test: run claimCompressor tests in npm test
[PR #635](https://github.com/agglayer/agglayer-contracts/pull/635) - ci: compiled-contracts drift check (+ regenerate stale artifacts)
[PR #633](https://github.com/agglayer/agglayer-contracts/pull/633) - fix(tools): make Timelock/Multisig modes of createNewRollup and initializeRollup usable
[PR #632](https://github.com/agglayer/agglayer-contracts/pull/632) - fix(safeMultisig): show full calldata and Ledger hashes, guard DelegateCall when signing
[PR #631](https://github.com/agglayer/agglayer-contracts/pull/631) - fix(safeMultisig): refuse delegatecalls to addresses without code
[PR #630](https://github.com/agglayer/agglayer-contracts/pull/630) - fix(manageRoles): use the timelock admin role of the target (DEFAULT_ADMIN_ROLE on OZ 5)
[PR #612](https://github.com/agglayer/agglayer-contracts/pull/612) - feat: harden sovereign genesis creation and add auditGenesis tool
[PR #627](https://github.com/agglayer/agglayer-contracts/pull/627) - Document that the default mnemonic is only for local tests
[PR #626](https://github.com/agglayer/agglayer-contracts/pull/626) - Harden CI workflows: npm ci, drop docker-compose download, least-privilege permissions
[PR #625](https://github.com/agglayer/agglayer-contracts/pull/625) - Document that forwardLET does not update the localBalanceTree
[PR #624](https://github.com/agglayer/agglayer-contracts/pull/624) - Document that updateRollupByRollupAdmin upgrades without init call
[PR #622](https://github.com/agglayer/agglayer-contracts/pull/622) - Document the timelock dependency on isEmergencyState
[PR #621](https://github.com/agglayer/agglayer-contracts/pull/621) - FEP tools: explicit new manager address for role transfers
[PR #620](https://github.com/agglayer/agglayer-contracts/pull/620) - Document that proxiedTokensManager transfer does not move existing tokens
[PR #619](https://github.com/agglayer/agglayer-contracts/pull/619) - Document that upgrade initializers must be called atomically
[PR #636](https://github.com/agglayer/agglayer-contracts/pull/636) - AggchainFEP: remove legacy initializers (v3.1.0)
[PR #623](https://github.com/agglayer/agglayer-contracts/pull/623) - updateRollup: StateTransition rollups must use initMigration
[PR #618](https://github.com/agglayer/agglayer-contracts/pull/618) - AggchainFEP: aggchainManager holds the legacy admin permissions
[PR #617](https://github.com/agglayer/agglayer-contracts/pull/617) - Add nonReentrant to bridgeMessageWETH and migrateLegacyToken
[PR #629](https://github.com/agglayer/agglayer-contracts/pull/629) - AggOracleCommittee v2.0.0: signature-based committee + tooling
[PR #606](https://github.com/agglayer/agglayer-contracts/pull/606) - Fix inconsistency: updating lastUpdatedDepositCount on backwardLET & …
[PR #611](https://github.com/agglayer/agglayer-contracts/pull/611) - fix(getRollupData): use previous-version ABI for events, newest+fallback for AddNewRollupType
[PR #609](https://github.com/agglayer/agglayer-contracts/pull/609) - chore: sync main into develop
[PR #607](https://github.com/agglayer/agglayer-contracts/pull/607) - new sp1 v6.1 verifier

---

## [v12.2.1] - 2025-12-18

### ✨ New Features
- contracts/sovereignChains/AgglayerBridgeL2.sol: v1.1.0 -> v1.2.0
- New tooling package (v12.2.1)

### 📜 Changelog (PRs)
[PR #533](https://github.com/agglayer/agglayer-contracts/pull/533) - upgrade script etrog -> sovereign
[PR #579](https://github.com/agglayer/agglayer-contracts/pull/579) - Feature/improve tool manage roles
[PR #569](https://github.com/agglayer/agglayer-contracts/pull/569) - script push docker all release
[PR #568](https://github.com/agglayer/agglayer-contracts/pull/568) - Feature/emit detailed events
[PR #573](https://github.com/agglayer/agglayer-contracts/pull/573) - test(foundry): fix Foundry test base
[PR #548](https://github.com/agglayer/agglayer-contracts/pull/548) - feat: obsolete rollup type script
[PR #572](https://github.com/agglayer/agglayer-contracts/pull/572) - Remove old unused tests
[PR #566](https://github.com/agglayer/agglayer-contracts/pull/566) - support previous genesis-base versions
[PR #545](https://github.com/agglayer/agglayer-contracts/pull/545) - compare genesis tool
[PR #564](https://github.com/agglayer/agglayer-contracts/pull/564) - Cleanup upgrade to v2
[PR #562](https://github.com/agglayer/agglayer-contracts/pull/562) - Cleanup old testnets
[PR #561](https://github.com/agglayer/agglayer-contracts/pull/561) - Remove boilerplate code in tests using common consts
[PR #547](https://github.com/agglayer/agglayer-contracts/pull/547) - feat: add Foundry support and add minimum testing framework
[PR #550](https://github.com/agglayer/agglayer-contracts/pull/550) - add tests tools
[PR #485](https://github.com/agglayer/agglayer-contracts/pull/485) - add test claim reentrancy
[PR #559](https://github.com/agglayer/agglayer-contracts/pull/559) - deployOutpost: delete not used example params
[PR #558](https://github.com/agglayer/agglayer-contracts/pull/558) - fix: deploy aggoracle committee
[PR #557](https://github.com/agglayer/agglayer-contracts/pull/557) - minor fixes
[PR #554](https://github.com/agglayer/agglayer-contracts/pull/554) - add script upgrade gerL2 etrog to sovereign
[PR #555](https://github.com/agglayer/agglayer-contracts/pull/555) - add spearbits audit
[PR #508](https://github.com/agglayer/agglayer-contracts/pull/508) - Feature/ongoing v0.3.0
[PR #551](https://github.com/agglayer/agglayer-contracts/pull/551) - Update CHANGELOG.md v12.1.2
[PR #549](https://github.com/agglayer/agglayer-contracts/pull/549) - add final report v0.3.5
[PR #468](https://github.com/agglayer/agglayer-contracts/pull/468) - minor changes on LICENSE

---

## [v12.1.2] - 2025-10-14

### 🚨 Breaking Changes
- New tooling package (v12.1.2)
- Rename & Reorg: contracts/v2/PolygonRollupManager.sol -> contracts/AgglayerManager.sol: v1.0.0
- Rename & Reorg: contracts/v2/PolygonZkEVMBridgeV2.sol -> contracts/AgglayerBridge.sol: v1.1.0
- Rename & Reorg: contracts/v2/PolygonZkEVMGlobalExitRootV2.sol -> contracts/AgglayerGER.sol: v1.0.0
- Reorg: contracts/v2/AggLayerGateway.sol -> contracts/AggLayerGateway.sol: v1.1.0
- Rename & Reorg: contracts/v2/sovereignChains/BridgeL2SovereignChain.sol -> contracts/sovereignChains/AgglayerBridgeL2.sol: v1.1.0
- Rename & Reorg: contracts/v2/sovereignChains/GlobalExitRootManagerL2SovereignChain.sol -> contracts/sovereignChains/AgglayerGERL2.sol: v1.0.0
- Reorg: contracts/v2/sovereignChains/AggOracleCommittee.sol -> contracts/sovereignChains/AggOracleCommittee.sol: v1.0.0

### ✨ New Features
- ➕ New! contracts/aggchains/AggchainECDSAMultisig.sol: v1.0.0
- ➕ New! contracts/aggchains/AggchainFEP.sol: v3.0.0 // Op L2OO Semantic version
- ➕ New! contracts/sovereignChains/AggOracleCommittee.sol: v1.0.0

### 📜 Changelog (PRs)
[PR #546](https://github.com/agglayer/agglayer-contracts/pull/546) - fix sovereign genesis tool
[PR #543](https://github.com/agglayer/agglayer-contracts/pull/543) - Feature/fix upgrade v12
[PR #544](https://github.com/agglayer/agglayer-contracts/pull/544) - Feature/full upgrade v12
[PR #527](https://github.com/agglayer/agglayer-contracts/pull/527) - Feature/udpate tools
[PR #542](https://github.com/agglayer/agglayer-contracts/pull/542) - renaming timelock
[PR #537](https://github.com/agglayer/agglayer-contracts/pull/537) - Feature/audit remediations
[PR #538](https://github.com/agglayer/agglayer-contracts/pull/538) - several remediations
[PR #534](https://github.com/agglayer/agglayer-contracts/pull/534) - Feature/fix migration
[PR #536](https://github.com/agglayer/agglayer-contracts/pull/536) - fix genesis bridgeLib + inconsistencies
[PR #526](https://github.com/agglayer/agglayer-contracts/pull/526) - reorg v2 -> contracts
[PR #525](https://github.com/agglayer/agglayer-contracts/pull/525) - Feature/renaming agglayer
[PR #532](https://github.com/agglayer/agglayer-contracts/pull/532) - allow aggchainECDSAMultig with isVanillaClient = false. Add batchData…
[PR #529](https://github.com/agglayer/agglayer-contracts/pull/529) - all global owners
[PR #524](https://github.com/agglayer/agglayer-contracts/pull/524) - Feature/initialize tool refactor
[PR #528](https://github.com/agglayer/agglayer-contracts/pull/528) - Internal audit + initializaiton fixes
[PR #522](https://github.com/agglayer/agglayer-contracts/pull/522) - feat: Finished upgrade contracts to v12 script
[PR #504](https://github.com/agglayer/agglayer-contracts/pull/504) - [v0.3.5 phase III]:newConsensusType-outpostsL2
[PR #520](https://github.com/agglayer/agglayer-contracts/pull/520) - small docs fixes
[PR #519](https://github.com/agglayer/agglayer-contracts/pull/519) - Fix found informationals
[PR #517](https://github.com/agglayer/agglayer-contracts/pull/517) - internal audit fixes and PR comments
[PR #518](https://github.com/agglayer/agglayer-contracts/pull/518) - trigger tests on feature/outposts branch
[PR #516](https://github.com/agglayer/agglayer-contracts/pull/516) - update changelog
[PR #507](https://github.com/agglayer/agglayer-contracts/pull/507) - add critical tooling tag check
[PR #515](https://github.com/agglayer/agglayer-contracts/pull/515) - Rebase multisig PR with outposts current work
[PR #511](https://github.com/agglayer/agglayer-contracts/pull/511) - Audit remediations
[PR #506](https://github.com/agglayer/agglayer-contracts/pull/506) - L2OO v3
[PR #509](https://github.com/agglayer/agglayer-contracts/pull/509) - Add IVersion interface
[PR #499](https://github.com/agglayer/agglayer-contracts/pull/499) - agg oracle comittee
[PR #502](https://github.com/agglayer/agglayer-contracts/pull/502) - update versions


---

> This CHANGELOG is a bit different; we are only adding the versions for the first time.
> In the Breaking Changes section, we’ve listed the versions that have been changed.
> In the New Features section, we’ve listed the versions that didn’t exist before.

## [v11.0.0-rc.3] - 2025-07-24

### 🚨 Breaking Changes
- contracts/v2/PolygonRollupManager.sol: al-v0.3.1
- contracts/v2/PolygonZkEVMBridgeV2.sol: al-v0.3.1
- contracts/v2/PolygonZkEVMGlobalExitRootV2.sol: al-v0.3.0
- contracts/v2/sovereignChains/GlobalExitRootManagerL2SovereignChain.sol: al-v0.3.0
- contracts/v2/sovereignChains/BridgeL2SovereignChain.sol: v10.1.2

### 📝 Updates / 🐛 Bugfixes
- New tooling package (v11.0.0)

### 📜 Changelog (PRs)
[PR #478](https://github.com/agglayer/agglayer-contracts/pull/478) - Feature/zk evm to pp
[PR #500](https://github.com/agglayer/agglayer-contracts/pull/500) - Slack Release Notification Bot
[PR #498](https://github.com/agglayer/agglayer-contracts/pull/498) - Add build & push docker GHA
[PR #494](https://github.com/agglayer/agglayer-contracts/pull/494) - Feature/merge zkevm to pp
[PR #495](https://github.com/agglayer/agglayer-contracts/pull/495) - add test invalid global index
[PR #489](https://github.com/agglayer/agglayer-contracts/pull/489) - fix: update readme
[PR #493](https://github.com/agglayer/agglayer-contracts/pull/493) - add audit report migration
[PR #492](https://github.com/agglayer/agglayer-contracts/pull/492) - fix getGitInfo tool upgrade v0.3.1
[PR #491](https://github.com/agglayer/agglayer-contracts/pull/491) - Update migration ALGateway
[PR #490](https://github.com/agglayer/agglayer-contracts/pull/490) - Remediations migration
[PR #483](https://github.com/agglayer/agglayer-contracts/pull/483) - add rollupTypes maiunnet 10, 11 and 12
[PR #486](https://github.com/agglayer/agglayer-contracts/pull/486) - check global index
[PR #487](https://github.com/agglayer/agglayer-contracts/pull/487) - fix comment
[PR #482](https://github.com/agglayer/agglayer-contracts/pull/482) - merge tests & validate upgrade zkevmetrog
[PR #471](https://github.com/agglayer/agglayer-contracts/pull/471) - add tools to update rangeVkeyCommitment & aggregationVkey
[PR #472](https://github.com/agglayer/agglayer-contracts/pull/472) - Feature/sp1 v5
[PR #475](https://github.com/agglayer/agglayer-contracts/pull/475) - fix initialize rollup tool
[PR #481](https://github.com/agglayer/agglayer-contracts/pull/481) - add OZ comment renamed & test validateUpgrade
[PR #479](https://github.com/agglayer/agglayer-contracts/pull/479) - Feature/add test migrate


