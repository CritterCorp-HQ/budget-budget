/**
 * What kind of app this is. Set once by the app, not per installation, so it is a constant and
 * not an environment variable (docs/template.md#single-person-mode).
 *
 * Single-person mode: nobody shares. Every account has exactly one workspace, created for it;
 * the web app hides choosing, creating, sharing and deleting workspaces and the user
 * administration, and the API refuses them (docs/platform.md#single-person-mode). The data model
 * is the same either way (ADR 0027).
 */
export const SINGLE_PERSON_MODE: boolean = false;

/** Name of the workspace created for an account in single-person mode (renamable). */
export const SINGLE_PERSON_WORKSPACE_NAME = "Budget Budget";
