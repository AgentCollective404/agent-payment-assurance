/**
 * Later phases plug in here. None of these are implemented.
 * The lab, scan, and mock provider interfaces are the extension points.
 */
export const EXTENSIONS = {
  githubAction: null,
  npmPackage: null,
  pythonPackage: null,
  monitoring: null,
  regressionReplay: null,
} as const;

export type ExtensionName = keyof typeof EXTENSIONS;
