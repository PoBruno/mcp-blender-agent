# Contributing

Bug reports, ideas and pull requests are welcome.

## Bugs

Open an [issue](https://github.com/PoBruno/mcp-blender-agent/issues) with your Blender version, operating system, MCP client, the tool call and what it returned.

Found a security problem? Open an issue that only asks for a private contact, without the details.

## Code

For anything bigger than a fix, open an issue first so we agree on the approach. The [roadmap](ROADMAP.md) shows where the project is going.

```bash
git clone https://github.com/PoBruno/mcp-blender-agent.git
cd mcp-blender-agent/Tools
npm install
npm run build
npm test
```

The tests need Blender 4.5 or newer on `PATH`, or `BLENDER_BIN` pointing at it. They start their own Blender and do not touch your settings.

[CLAUDE.md](CLAUDE.md) has the layout, the rules and the conventions, for people and agents alike.

## Pull requests

- Branch from `dev` and open the pull request against `dev`.
- One subject per pull request.
- New tools and fixes come with a test.
- Run `npm run digest` if you added or renamed a tool.
- Say what changed, why, and how you tested it.

CI runs the tests on Blender 4.5, 5.2 and 5.3. By contributing you agree to the [MIT license](LICENSE).
