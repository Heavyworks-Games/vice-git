// Web pages of a hosted remote: GitHub, GitLab, Bitbucket (other hosts get GitHub-style paths,
// which Gitea / Forgejo / Codeberg share).

const enc = (s) => String(s).split('/').map(encodeURIComponent).join('/');

function hostOf(web) {
  try {
    return new URL(web).hostname.toLowerCase();
  } catch {
    return '';
  }
}

/** "GitHub", "GitLab", "Bitbucket" or the host name. */
export function hostName(web) {
  const h = hostOf(web);
  if (h.includes('github')) return 'GitHub';
  if (h.includes('gitlab')) return 'GitLab';
  if (h.includes('bitbucket')) return 'Bitbucket';
  return h.replace(/^www\./, '') || 'the web';
}

/** URLs of a remote's pages. web: https://host/owner/repo */
export function webLinks(web) {
  const h = hostOf(web);
  const gl = h.includes('gitlab');
  const bb = h.includes('bitbucket');
  return {
    name: hostName(web),
    repo: web,
    branch: (b) => (gl ? `${web}/-/tree/${enc(b)}` : bb ? `${web}/src/${enc(b)}` : `${web}/tree/${enc(b)}`),
    commit: (sha) => (gl ? `${web}/-/commit/${sha}` : bb ? `${web}/commits/${sha}` : `${web}/commit/${sha}`),
    file: (ref, p) => (gl ? `${web}/-/blob/${enc(ref)}/${enc(p)}` : bb ? `${web}/src/${enc(ref)}/${enc(p)}` : `${web}/blob/${enc(ref)}/${enc(p)}`),
    newPull: (b) =>
      gl
        ? `${web}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${encodeURIComponent(b)}`
        : bb
          ? `${web}/pull-requests/new?source=${encodeURIComponent(b)}`
          : `${web}/compare/${enc(b)}?expand=1`,
    pulls: gl ? `${web}/-/merge_requests` : bb ? `${web}/pull-requests` : `${web}/pulls`,
    pullsLabel: gl ? 'Merge requests' : 'Pull requests',
    newPullLabel: gl ? 'Create merge request' : 'Create pull request',
    issues: gl ? `${web}/-/issues` : `${web}/issues`,
    ci: gl ? `${web}/-/pipelines` : bb ? `${web}/pipelines` : h.includes('github') ? `${web}/actions` : null,
    ciLabel: h.includes('github') ? 'Actions' : 'Pipelines',
  };
}
