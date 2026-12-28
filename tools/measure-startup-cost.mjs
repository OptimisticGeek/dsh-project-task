#!/usr/bin/env node
/**
 * Reproducible startup-cost estimate for the task-mode prompt material.
 *
 * The baseline recorded in V0.2.0/M-0033 was ~15005 tokens:
 *   persona prefix 8093 + project-task-board skill 4294 + policy show full 1865
 *   + milestone list 518 + status/ready/inbox 235.
 * The ratios below reproduce those component estimates from their text sizes;
 * the same ratios are then applied to the trimmed material and startup CLI
 * outputs so before/after are compared on one ruler.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(process.argv[2] || fileURLToPath(new URL('..', import.meta.url)))
const RATIOS = {
  prose: 1.511, // Chinese prose/markdown chars per token (persona + SKILL.md baseline)
  policyJson: 2.773, // policy show --json chars per token
  milestoneCli: 2.255, // milestone list text chars per token
  smallCli: 2.49, // status + ready + inbox text chars per token
}
const BASELINE = {
  persona: 8093,
  skill: 4294,
  policy: 1865,
  milestones: 518,
  smallCli: 235,
  total: 15005,
}

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

function personaPrefix() {
  const patch = read('cordis.patch.yml')
  const marker = '              prefix: |\n'
  const start = patch.indexOf(marker)
  if (start < 0) throw new Error('persona prefix marker not found')
  const rest = patch.slice(start + marker.length)
  const end = rest.search(/^          - id:/m)
  if (end < 0) throw new Error('persona prefix end marker not found')
  return rest
    .slice(0, end)
    .split(/\r?\n/)
    .map((line) => line.replace(/^                /, ''))
    .join('\n')
    .trim()
}

function cli(args) {
  return execFileSync(process.execPath, [path.join(ROOT, 'bin', 'ptask.mjs'), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, PTASK_DAEMON: '0', PTASK_DETAIL_AUTOSTART: '0' },
    windowsHide: true,
  }).trim()
}

const persona = personaPrefix()
const skill = read('skill/project-task-board/SKILL.md')
const cliDoc = read('skill/project-task-board/references/cli.md')
const bossSkill = read('skill/boss-communication/SKILL.md')
const policyFull = cli(['policy', 'show', '--json'])
const policyBrief = cli(['policy', 'show', '--json', '--brief'])
const milestones = cli(['milestone', 'list'])
const milestonesActive = cli(['milestone', 'list', '--active'])
const status = cli(['status'])
const ready = cli(['ready'])
const inbox = cli(['inbox'])

const est = (text, ratio) => Math.round(text.length / ratio)
const startup = {
  persona: est(persona, RATIOS.prose),
  skill: est(skill, RATIOS.prose),
  policy: est(policyBrief, RATIOS.policyJson),
  milestones: est(milestonesActive, RATIOS.milestoneCli),
  smallCli: est(status + ready + inbox, RATIOS.smallCli),
}
startup.total = Object.values(startup).reduce((sum, value) => sum + value, 0)
const reduction = ((BASELINE.total - startup.total) / BASELINE.total) * 100

console.log(
  JSON.stringify(
    {
      root: ROOT,
      ratios: RATIOS,
      baseline: {
        ...BASELINE,
        chars: {
          persona: 12231,
          skill: 6488,
          policyFull: policyFull.length,
          milestones: 1168,
          smallCli: status.length + ready.length + inbox.length,
        },
      },
      now: {
        chars: {
          persona: persona.length,
          skill: skill.length,
          cli: cliDoc.length,
          bossSkill: bossSkill.length,
          policyBrief: policyBrief.length,
          milestonesActive: milestonesActive.length,
          milestonesFull: milestones.length,
          smallCli: status.length + ready.length + inbox.length,
        },
        tokens: startup,
        reductionPercent: Number(reduction.toFixed(1)),
        targetMax: 6000,
        targetReductionPercent: 60,
        pass: startup.total <= 6000 && reduction >= 60,
      },
    },
    null,
    2,
  ),
)
