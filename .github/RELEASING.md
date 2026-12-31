# Publishing Obsidian Canvas

## One-time setup

In [Marketplace publisher management](https://marketplace.visualstudio.com/manage/publishers/), select `dladdr`, open **Trusted Publishing** and create a GitHub Actions policy.

| Field | Value |
| --- | --- |
| Policy name | `vsob-releases` |
| Repository owner | `dladdr` |
| Repository | `vsob` |
| Workflow | `release.yml` |
| Environment | Leave blank |

Only the Marketplace job in [release.yml](workflows/release.yml) can request a GitHub OIDC token. It uses [Marketplace Trusted Publishing](https://code.visualstudio.com/api/working-with-extensions/publishing-extension#_publish-with-github-actions-and-trusted-publishing) without a stored personal access token.

## New releases

Push a `vX.Y.Z` tag matching the committed package version. After the tests pass, the workflow packages the extension once, uploads it to GitHub and checks the downloaded VSIX against the build's SHA-256 digest, publisher, name and version before publishing it to the Marketplace.

If Marketplace publishing fails, fix the cause and choose **Re-run failed jobs** in GitHub Actions. The publish step skips versions that already exist.

## Existing GitHub releases

To publish an existing stable release that predates this workflow, tag the commit containing the publishing workflow with `marketplace/` followed by the original release tag. For example, to publish the VSIX attached to `v1.0.4`, run the following from the updated default branch.

```bash
git tag -a marketplace/v1.0.4 -m "Publish v1.0.4 to VS Marketplace"
git push origin refs/tags/marketplace/v1.0.4
```

This skips the build, verifies the asset against GitHub's SHA-256 digest and checks its identity and version. The original tag and release stay unchanged.
