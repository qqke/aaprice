## Development

## Release rule

1. 完成改动并验证后，先在用户当前使用的本地工作区暂存本次改动并执行 `git commit`。用 `git status --short` 和 `git log -1` 确认本次改动已提交，保留用户的其他改动。
2. 将这个本地提交推送到对应的 GitHub 分支，核对远端提交 SHA 与本地一致，再检查该提交触发的 GitHub Actions 部署。部署结束后报告结果，失败时说明原因。
3. 如果当前工作区无法提交，或本地提交无法推送，停止发布并说明具体阻塞。其他工作区的提交或直接在 GitHub 创建的提交不可代替当前工作区的本地提交。

When starting the dev server, use background mode:

```
astro dev --background
```

Manage the background server with `astro dev stop`, `astro dev status`, and `astro dev logs`.

## Documentation

Full documentation: https://docs.astro.build

Consult these guides before working on related tasks:

- [Adding pages, dynamic routes, or middleware](https://docs.astro.build/en/guides/routing/)
- [Working with Astro components](https://docs.astro.build/en/basics/astro-components/)
- [Using React, Vue, Svelte, or other framework components](https://docs.astro.build/en/guides/framework-components/)
- [Adding or managing content](https://docs.astro.build/en/guides/content-collections/)
- [Adding styles or using Tailwind](https://docs.astro.build/en/guides/styling/)
- [Supporting multiple languages](https://docs.astro.build/en/guides/internationalization/)
