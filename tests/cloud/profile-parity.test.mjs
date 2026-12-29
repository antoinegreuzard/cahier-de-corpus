import test from "node:test";
import { createCloud } from "../helpers/cloud.mjs";
import { profileContract } from "../helpers/profile-contract.mjs";

test("contrat commun des profils : Worker Cloudflare historique", async (t) => {
  const { mf, admin, reader } = createCloud();
  t.after(() => mf.dispose());
  await profileContract(
    (path, init) => mf.dispatchFetch("http://localhost" + path, init),
    { admin, reader },
  );
});
