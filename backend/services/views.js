'use strict';
// Shared read queries and the public shape of projects and builds.
const ACTIVE = "'QUEUED','PREPARING','BUILDING','SIGNING'";

const PROJECT_SQL = `SELECT p.id, p.name, p.description, p.status, p.reject_reason, p.package_name, p.version_name, p.version_code, p.created_at, p.owner_id,
  u.email AS owner, f.original_name AS file_name, f.size, f.project_type, (p.icon_name IS NOT NULL) AS has_icon,
  lb.id AS build_id, lb.status AS build_status
  FROM projects p JOIN uploads f ON f.project_id = p.id JOIN users u ON u.id = p.owner_id
  LEFT JOIN builds lb ON lb.id = (SELECT MAX(id) FROM builds WHERE project_id = p.id)`;

const BUILD_SQL = `SELECT b.id, b.project_id, b.variant, b.status, b.stage, b.progress, b.error, b.diagnosis, b.cancel_requested, b.retry_of,
  b.created_at, b.started_at, b.finished_at, p.name AS project, p.owner_id, u.email AS owner,
  a.size AS apk_size, a.sha256 AS apk_sha256, a.package_name AS apk_package, a.version_name AS apk_version, a.version_code AS apk_version_code,
  a.min_sdk, a.target_sdk, a.id AS artifact_id, (SELECT COUNT(*) FROM downloads d WHERE d.artifact_id = a.id) AS downloads
  FROM builds b JOIN projects p ON p.id = b.project_id JOIN users u ON u.id = p.owner_id LEFT JOIN apk_artifacts a ON a.build_id = b.id`;

// Lifecycle: the approval state until a build exists, then the latest build's state.
const project = (p) => ({ ...p, state: p.status === 'APPROVED' && p.build_status ? p.build_status : p.status });

const build = (b) => {
  const { artifact_id: a, apk_size: size, apk_sha256: sha256, apk_package: pkg, apk_version: version, apk_version_code: code, min_sdk: min, target_sdk: target, ...rest } = b;
  const end = b.finished_at ? Date.parse(b.finished_at) : Date.now();
  return { ...rest, duration: b.started_at ? Math.max(0, Math.round((end - Date.parse(b.started_at)) / 1000)) : null,
    artifact: a ? { size, sha256, package: pkg, versionName: version, versionCode: code, minSdk: min, targetSdk: target } : null };
};

module.exports = { ACTIVE, PROJECT_SQL, BUILD_SQL, project, build };
