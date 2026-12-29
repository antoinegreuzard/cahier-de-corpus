import test from "node:test";
import { cloudReading } from "../helpers/cloud-reading.mjs";
import {
  contractFiles,
  profileContract,
} from "../helpers/profile-contract.mjs";

test("contrat commun des profils : Worker Cloudflare historique", async (t) => {
  const { mf, admin, reader, publish } = await cloudReading(
    contractFiles.map(([path, body]) => ({ path, body })),
  );
  t.after(() => mf.dispose());
  await publish();
  await profileContract(
    (path, init) => mf.dispatchFetch("http://localhost" + path, init),
    { admin, reader },
  );
});
