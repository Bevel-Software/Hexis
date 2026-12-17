/**
 * The server's two id routes, for a test: `resolve-id` (an id to its file)
 * and `resolve-path` (a file to its id). Given as the `authFetch` of a test
 * that mocks `lib/api`, so the app's own code asks as it does in a browser.
 *
 * `nodes` is, per branch, the path of each id. An id or a path not listed
 * answers 404, as the server does for a file with no id. Every request is
 * kept in `asked`, as `<branch> <route> <id or path>`.
 *
 * The app remembers an answer for a short while, so each test names ids and
 * paths of its own.
 */
export function nodeRoutes(nodes: Record<string, Record<string, string>>) {
  const asked: string[] = [];
  const answer = (body: unknown) =>
    ({ ok: body !== null, status: body === null ? 404 : 200, json: async () => body }) as unknown as Response;
  const authFetch = async (url: string): Promise<Response> => {
    const byId = /^\/api\/workspace\/([^/]+)\/resolve-id\/([^/?]+)$/.exec(url);
    if (byId) {
      const branch = decodeURIComponent(byId[1]!);
      const id = decodeURIComponent(byId[2]!);
      asked.push(`${branch} resolve-id ${id}`);
      const path = nodes[branch]?.[id];
      return answer(path === undefined ? null : { workspacePath: path });
    }
    const byPath = /^\/api\/workspace\/([^/]+)\/resolve-path\?path=(.*)$/.exec(url);
    if (byPath) {
      const branch = decodeURIComponent(byPath[1]!);
      const path = decodeURIComponent(byPath[2]!);
      asked.push(`${branch} resolve-path ${path}`);
      const id = Object.entries(nodes[branch] ?? {}).find(([, at]) => at === path)?.[0];
      return answer(id === undefined ? null : { id });
    }
    return answer(null);
  };
  return { authFetch, asked };
}
