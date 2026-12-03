import { type DoctorFinding, doctorFindingId } from "../../domain/doctor/model.js";
/**
 * Installation and hosts — `selfDoctor` plus the catalog's own state report.
 *
 * Nothing is re-derived. `reportAllHostStates` already decides `ready` /
 * `installable` / `residual-config` and already writes the exact next command
 * into `advice`; this provider translates that into the common model and hands
 * the advice over as guidance rather than inventing a second phrasing of it.
 */
import { selfDoctor } from "../self/doctor-self.js";
import { type UninstallStep, plannedUninstall } from "../self/uninstall.js";
import { checkDistIntegrity, installedDistRoot } from "./dist-integrity.js";
import type { DoctorProvider, DoctorProviderInput, DoctorProviderOutput } from "./types.js";
import { coverage } from "./types.js";

const CATEGORY = "installation-hosts" as const;

export function createInstallationProvider(distRoot = installedDistRoot()): DoctorProvider {
  return {
    category: CATEGORY,
    async run(input: DoctorProviderInput): Promise<DoctorProviderOutput> {
      const report = await selfDoctor(input.ctx);
      const targets = report.data?.skill.targets ?? [];
      const findings: DoctorFinding[] = [await checkDistIntegrity(input.ctx.fs, distRoot)];

      for (const host of input.hosts) {
        const state = input.hostStates.find((candidate) => candidate.host === host.host);
        const leftovers =
          host.status === "residual-config" && !host.agent_workflow_installed
            ? await plannedUninstall(input.ctx, host.target)
            : [];
        findings.push(hostFinding(host, state?.advice ?? null, leftovers));
        const target = targets.find((candidate) => candidate.target === host.target);
        if (target !== undefined) findings.push(...targetFindings(host, target));
      }

      return {
        coverage: [
          coverage(CATEGORY, "hub", "checked"),
          ...input.hosts.map((host) => coverage(CATEGORY, host.host, "checked")),
        ],
        findings,
      };
    },
  };
}

function hostFinding(
  host: DoctorProviderInput["hosts"][number],
  advice: string | null,
  leftovers: readonly UninstallStep[],
): DoctorFinding {
  const evidence = [
    `estado del host: ${host.status}`,
    `runtime: ${host.runtime.state}${host.runtime.version === null ? "" : ` ${host.runtime.version}`}`,
    `agent-workflow instalado: ${host.agent_workflow_installed ? "sí" : "no"}`,
  ];
  const base = {
    id: doctorFindingId(host.host, CATEGORY, "agent-workflow"),
    host: host.host,
    category: CATEGORY,
    resource: { kind: "host", name: host.label, locator: host.target },
    evidence,
    ownership: "ours" as const,
  };
  if (host.agent_workflow_installed && host.runtime.state === "missing") {
    return {
      ...base,
      state: "warning",
      summary: `${host.label} tiene agent-workflow instalado, pero su binario no responde: instalación contradictoria`,
      impact:
        "el host no puede ejecutar los hooks ni los comandos de agent-workflow hasta restaurar el runtime",
      remediation: {
        kind: "manual",
        action: null,
        guidance: ["restaurá el binario del host y repetí aw doctor"],
      },
    };
  }
  if (host.status === "ready") {
    return {
      ...base,
      state: "healthy",
      summary: `agent-workflow está instalado en ${host.label} y su runtime responde`,
      impact: "las capacidades de agent-workflow se pueden invocar desde este host",
      remediation: { kind: "none", action: null, guidance: [] },
    };
  }
  const guidance = advice === null ? [] : [advice];
  if (host.status === "installable") {
    return {
      ...base,
      proposal: { op: "self.install-skill", args: { target: host.target } },
      state: "warning",
      summary: `${host.label} está en esta máquina y agent-workflow no está instalado ahí`,
      impact: "los comandos de agent-workflow no existen en ese host hasta instalarlo",
      remediation: { kind: "manual", action: null, guidance },
    };
  }
  // The config dir is the host's own: without anything of agent-workflow in it,
  // an uninstall would remove nothing and the finding would never clear.
  if (leftovers.length === 0) {
    return {
      ...base,
      state: "healthy",
      summary: `${host.label} dejó su carpeta de configuración sin runtime y agent-workflow no tiene nada ahí`,
      impact: "nada de agent-workflow queda en ese host: no hay qué retirar",
      remediation: { kind: "none", action: null, guidance: [] },
    };
  }
  return {
    ...base,
    evidence: [...evidence, ...leftovers.map((step) => `resto de agent-workflow: ${step.path}`)],
    // Retirar lo residual y instalar el bundle no pueden coexistir para un mismo
    // host: el catálogo declara un host `installable` O `residual-config`, nunca
    // los dos. Los hooks de un host sin runtime tampoco se proponen: ver
    // provider-plugins-hooks.
    proposal: { op: "self.uninstall", args: { target: host.target } },
    state: "warning",
    summary: `${host.label} dejó configuración de agent-workflow sin un runtime que la use`,
    impact: "la configuración residual puede confundir a otras herramientas que la lean",
    remediation: { kind: "manual", action: null, guidance },
  };
}

/**
 * The two things `selfDoctor` observes per destination that a host state cannot.
 *
 * Both are warnings and neither is inferred from a counter: a leftover reported
 * without its path, or a lock warning folded into the host's own state, is a
 * finding whose resource nobody can locate.
 */
function targetFindings(
  host: DoctorProviderInput["hosts"][number],
  target: {
    legacy_leftover?: boolean;
    legacy_leftover_path?: string;
    legacy_leftover_warning?: string;
    lock_warning?: string;
    path: string;
  },
): DoctorFinding[] {
  const findings: DoctorFinding[] = [];
  if (target.legacy_leftover === true) {
    findings.push({
      id: doctorFindingId(host.host, CATEGORY, "resto-legacy"),
      host: host.host,
      category: CATEGORY,
      resource: {
        kind: "bundle",
        name: "resto legacy",
        locator: target.legacy_leftover_path ?? target.path,
      },
      proposal: { op: "self.clean-legacy", args: { target: host.target } },
      state: "warning",
      summary: target.legacy_leftover_warning ?? "quedó un bundle de una instalación anterior",
      impact: "el host puede cargar documentos viejos junto a los vigentes",
      evidence: [`ruta observada: ${target.legacy_leftover_path ?? target.path}`],
      ownership: "ours",
      remediation: { kind: "manual", action: null, guidance: ["aw self clean-legacy"] },
    });
  }
  if (target.lock_warning !== undefined) {
    findings.push({
      id: doctorFindingId(host.host, CATEGORY, "lock"),
      host: host.host,
      category: CATEGORY,
      resource: { kind: "lock", name: "lock de skills", locator: target.path },
      proposal: { op: "self.install-skill", args: { target: host.target } },
      state: "warning",
      summary: target.lock_warning,
      impact: "el registro compartido de skills no describe lo que está instalado",
      evidence: [`destino: ${target.path}`],
      ownership: "ours",
      remediation: { kind: "manual", action: null, guidance: ["aw self install-skill"] },
    });
  }
  return findings;
}
