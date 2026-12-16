/** Data access for tag management (create, rename, recolour, delete). The list lives with the transactions. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../../api.ts";
import { ApiError, type Tag, tagsQuery } from "../accounts/queries.ts";

async function check<R extends Response>(res: R): Promise<R> {
  if (res.ok) return res;
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  throw new ApiError(res.status, body.error);
}

const byName = (a: Tag, b: Tag) => a.name.toLowerCase().localeCompare(b.name.toLowerCase());

export function useTagMutations(workspaceId: string) {
  const client = useQueryClient();
  const tagsApi = api.workspaces[":workspaceId"].tags;
  const key = tagsQuery(workspaceId).queryKey;
  // Renaming, recolouring and deleting change what the rows of the register show.
  const refresh = async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: key }),
      client.invalidateQueries({ queryKey: ["workspaces", workspaceId, "transactions"] }),
    ]);
  };
  return {
    /** Without a colour the server picks a random one from the palette. */
    create: useMutation({
      mutationFn: async (json: { name: string; color?: string }): Promise<Tag> =>
        // `check` throws for every non-2xx status, so only the 201 shape is left.
        (await (await check(await tagsApi.$post({ param: { workspaceId }, json }))).json()) as Tag,
      onSuccess: async (tag) => {
        // Show it right away, e.g. in the field that just created it.
        client.setQueryData(key, (old) =>
          old ? { tags: [...old.tags.filter((t) => t.id !== tag.id), tag].sort(byName) } : old,
        );
        await refresh();
      },
    }),
    update: useMutation({
      mutationFn: async ({ id, ...json }: { id: string; name?: string; color?: string }) =>
        (
          await check(await tagsApi[":tagId"].$patch({ param: { workspaceId, tagId: id }, json }))
        ).json(),
      onSuccess: refresh,
    }),
    remove: useMutation({
      mutationFn: async (id: string) =>
        check(await tagsApi[":tagId"].$delete({ param: { workspaceId, tagId: id } })),
      onSuccess: refresh,
    }),
  };
}
