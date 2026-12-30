import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Role } from "../core/domain.ts";
import { projectDir } from "../core/home.ts";
import { errorText, isSystemFailure, relativeTo, resolveReal } from "../std/compat.ts";
import { PATH, record } from "./record.ts";
import { FEATURE_ID } from "./ship.ts";
import type { Feature, Limits } from "./state.ts";

export interface FinishDependencies {
  repos: Partial<Record<Role, string>>;
  limits: Limits;
  isCompanyServer: boolean;
  notify: (featureId: string, text: string) => Promise<void>;
}

export class Finish {
  private readonly dependencies: FinishDependencies;

  constructor(dependencies: FinishDependencies) {
    this.dependencies = dependencies;
  }

  dropUndo(featureId: string): void {
    for (const root of new Set(Object.values(this.dependencies.repos))) {
      rmSync(path.join(projectDir(root), "undo", featureId), { recursive: true, force: true });
    }
  }

  async writeRecord(feature: Readonly<Feature>, targetRepo?: string): Promise<void> {
    const { repos, limits, isCompanyServer, notify } = this.dependencies;
    const repo = targetRepo ?? repos[Role.TECH_LEAD];
    if (repo === undefined || isCompanyServer) return;
    if (!FEATURE_ID.test(feature.id)) return;
    const relativePath = PATH.replace("{id}", feature.id);
    const fullPath = path.join(repo, relativePath);
    if (relativeTo(resolveReal(repo), resolveReal(fullPath)) === null) return;
    try {
      mkdirSync(path.dirname(fullPath), { recursive: true });
      writeFileSync(fullPath, record(feature, limits), "utf-8");
    } catch (error) {
      if (!isSystemFailure(error)) throw error;
      await notify(feature.id, `record not written: ${errorText(error)}`);
      return;
    }
    await notify(feature.id, `record written: ${relativePath}`);
  }
}
