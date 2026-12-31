import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { projectDir } from "../core/home.ts";
import { errorText, isSystemFailure } from "../std/errors.ts";
import { relativeTo, resolveReal } from "../std/files.ts";
import { record, recordPath } from "./record.ts";
import { FEATURE_ID } from "./ship.ts";
import type { Feature, Limits } from "./state.ts";

export interface FinishDependencies {
  repo: string | null;
  limits: Limits;
  isCompanyServer: boolean;
  secrets?: () => Readonly<Record<string, string>>;
  notify: (featureId: string, text: string) => Promise<void>;
}

export class Finish {
  private readonly dependencies: FinishDependencies;

  constructor(dependencies: FinishDependencies) {
    this.dependencies = dependencies;
  }

  dropUndo(featureId: string): void {
    const { repo } = this.dependencies;
    if (repo === null) return;
    rmSync(path.join(projectDir(repo), "undo", featureId), { recursive: true, force: true });
  }

  async writeRecord(feature: Readonly<Feature>, targetRepo?: string): Promise<void> {
    const { limits, isCompanyServer, notify } = this.dependencies;
    const repo = targetRepo ?? this.dependencies.repo;
    if (repo === null || isCompanyServer) return;
    if (!FEATURE_ID.test(feature.id)) return;
    const relativePath = recordPath(feature.id);
    const fullPath = path.join(repo, relativePath);
    if (relativeTo(resolveReal(repo), resolveReal(fullPath)) === null) return;
    try {
      mkdirSync(path.dirname(fullPath), { recursive: true });
      const secrets = this.dependencies.secrets?.() ?? {};
      writeFileSync(fullPath, record(feature, limits, secrets), "utf-8");
    } catch (error) {
      if (!isSystemFailure(error)) throw error;
      await notify(feature.id, `record not written: ${errorText(error)}`);
      return;
    }
    await notify(feature.id, `record written: ${relativePath}`);
  }
}
