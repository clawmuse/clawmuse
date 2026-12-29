import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { afterEach, assert, expect, test } from "vitest";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { createMemoryDeviceKeyStore } from "@getpaseo/client";
import { createHostClient } from "@getpaseo/client/node";
import { createTestPaseoDaemon } from "./test-utils/paseo-daemon.js";
import { RemoteAccess } from "./remote-access.js";

function ownerHttpStatus(socketPath: string, path: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ socketPath, path, method: "GET" }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });
}

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const close of cleanup.splice(0).toReversed()) await close();
});

test("local approval admits an independent controller, revocation closes it, and legacy access stays blocked", async () => {
  const root = await mkdtemp(join(tmpdir(), "paseo-access-e2e-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const access = new RemoteAccess(join(root, ".paseo"));
  const managerInvite = await access.createInvitation(
    { principalId: "local", local: true, manager: true },
    { bootstrap: true },
  );
  const operatorInvite = await access.createInvitation(
    { principalId: "local", local: true, manager: false },
    {},
  );
  const operatorToken = randomBytes(32).toString("base64url");
  const operatorEntry = await access.requestPairing({
    token: operatorToken,
    invitation: operatorInvite.token,
  });
  await access.decide(
    { principalId: "local", local: true, manager: false },
    operatorEntry.id,
    true,
    true,
  );
  const instance = await createTestPaseoDaemon({ paseoHomeRoot: root });
  cleanup.push(() => instance.close());
  const endpoint = `127.0.0.1:${instance.port}`;
  const local = createHostClient(instance.ownerEndpoint!, {
    clientId: "local",
    reconnect: { enabled: false },
  });
  cleanup.push(() => local.close());
  await local.connect();
  expect((await fetch(`http://${endpoint}/api/status`)).status).toBe(401);
  expect(await ownerHttpStatus(instance.ownerEndpoint!, "/api/status")).toBe(200);

  expect((await local.getRemoteAccessState()).state.canPair).toBe(true);
  const address = endpoint;
  const approver = local;
  const managerToken = randomBytes(32).toString("base64url");
  let pendingId = "";
  const manager = createHostClient(address, {
    clientId: "manager",
    controllerCredential: { token: managerToken, invitation: managerInvite.token },
    onPairingPending: (pending) => {
      pendingId = pending.controllerId;
    },
    reconnect: { enabled: false },
  });
  cleanup.push(() => manager.close());
  const connected = manager.connect();
  await expect.poll(() => pendingId, { timeout: 10_000 }).not.toBe("");
  expect(manager.isConnected).toBe(false);
  await approver.decideRemotePairing({ controllerId: pendingId, approve: true, persistent: true });
  await connected;
  expect((await manager.getRemoteAccessState()).state.canManage).toBe(true);
  expect((await approver.getRemoteAccessState()).state).toMatchObject({
    controlledOnly: true,
    canManage: false,
    canRevoke: true,
  });
  await expect(approver.setControlledOnly(false)).rejects.toThrow("management authorization");
  await expect(approver.addHost({ connection: "127.0.0.1:1" })).rejects.toThrow("controlled-only");
  const operator = createHostClient(address, {
    clientId: "operator",
    controllerCredential: { token: operatorToken },
    reconnect: { enabled: false },
  });
  cleanup.push(() => operator.close());
  await operator.connect();
  expect((await operator.getRemoteAccessState()).state).toMatchObject({
    canManage: false,
    canRevoke: false,
  });
  await expect(operator.createRemoteAccessInvitation({ manager: true })).rejects.toThrow(
    "authorization",
  );
  await manager.revokeRemoteController(operatorEntry.id);
  await expect.poll(() => operator.isConnected, { timeout: 10_000 }).toBe(false);
  const revoked = createHostClient(address, {
    clientId: "revoked",
    controllerCredential: { token: operatorToken },
    reconnect: { enabled: false },
  });
  cleanup.push(() => revoked.close());
  await expect(revoked.connect()).rejects.toThrow();
  const uncredentialed = createHostClient(address, {
    clientId: "legacy",
    reconnect: { enabled: false },
  });
  cleanup.push(() => uncredentialed.close());
  await expect(uncredentialed.connect()).rejects.toThrow("device_authorization_required");

  const localStateBeforeRevoke = (await approver.getRemoteAccessState()).state;
  expect(localStateBeforeRevoke.controllers).toHaveLength(1);
  await approver.revokeRemoteController(localStateBeforeRevoke.controllers[0]!.id);
  await expect.poll(() => manager.isConnected, { timeout: 10_000 }).toBe(false);
  expect((await approver.getRemoteAccessState()).state).toMatchObject({
    controlledOnly: true,
    controllers: [],
  });
  const revokedManager = createHostClient(address, {
    clientId: "revoked-manager",
    controllerCredential: { token: managerToken },
    reconnect: { enabled: false },
  });
  cleanup.push(() => revokedManager.close());
  await expect(revokedManager.connect()).rejects.toThrow();
});

test("pairing links keep enrolled devices connected and allow reconnect only with a live credential", async () => {
  const instance = await createTestPaseoDaemon({
    relayEnabled: true,
    relayEndpoint: "127.0.0.1:1",
    relayUseTls: false,
  });
  cleanup.push(() => instance.close());
  const local = createHostClient(instance.ownerEndpoint!, {
    clientId: "local",
    reconnect: { enabled: false },
  });
  cleanup.push(() => local.close());
  await local.connect();
  const keys = createMemoryDeviceKeyStore();
  const phone = (deviceKeyStore = keys, invite?: string) => {
    const client = createHostClient(`127.0.0.1:${instance.port}`, {
      clientId: "phone",
      deviceKeyStore,
      invite,
      reconnect: { enabled: false },
    });
    cleanup.push(() => client.close());
    return client;
  };
  const original = phone();
  await original.connect();
  const { enrolledCredentialId } = await original.setAccessPolicy({ relayRequiresAuth: true });
  assert(enrolledCredentialId);
  const guestKeys = createMemoryDeviceKeyStore();
  const { token } = await local.createAccessInvitation({
    targetKind: "new_account",
    targetLabel: "Read only",
    targetPermissions: ["daemon.read"],
  });
  const guest = phone(guestKeys, token);
  await guest.connect();
  await guest.close();

  await local.createRemoteAccessInvitation();
  await original.ping({ timeoutMs: 2000 });
  await original.close();
  await local.createRemoteAccessInvitation();
  expect(new RemoteAccess(instance.paseoHome).retainedCredentialIds).toContain(
    enrolledCredentialId,
  );
  await expect(phone(createMemoryDeviceKeyStore()).connect()).rejects.toThrow();
  await local.setRemoteAccessReceiving(false);
  await expect(phone().connect()).rejects.toThrow();
  await local.setRemoteAccessReceiving(true);
  const returningGuest = phone(guestKeys);
  await returningGuest.connect();
  expect(returningGuest.getLastServerInfoMessage()?.permissions).toEqual(["daemon.read"]);
  const reconnected = phone();
  await reconnected.connect();
  expect(reconnected.getLastServerInfoMessage()?.currentCredentialId).toBe(enrolledCredentialId);
  await local.revokeAccessCredential(enrolledCredentialId);
  await expect.poll(() => reconnected.isConnected, { timeout: 10_000 }).toBe(false);
  await expect(phone().connect()).rejects.toThrow();
  await local.createRemoteAccessInvitation({ bootstrap: true });
  await expect.poll(() => returningGuest.isConnected, { timeout: 10_000 }).toBe(false);
  await expect(phone(guestKeys).connect()).rejects.toThrow();
});

test("a local account binding admits same-account clients without approval and revokes them independently", async () => {
  const root = await mkdtemp(join(tmpdir(), "paseo-account-access-e2e-"));
  cleanup.push(() => rm(root, { recursive: true, force: true }));
  const instance = await createTestPaseoDaemon({
    paseoHomeRoot: root,
    relayEnabled: true,
    relayEndpoint: "127.0.0.1:1",
    relayUseTls: false,
  });
  cleanup.push(() => instance.close());
  const endpoint = `127.0.0.1:${instance.port}`;
  const local = createHostClient(instance.ownerEndpoint!, {
    clientId: "local",
    reconnect: { enabled: false },
  });
  cleanup.push(() => local.close());
  await local.connect();
  const { accountKey } = await local.bindClawMuseAccount("alice");
  const serverId = local.getLastServerInfoMessage()!.serverId;
  const token = randomBytes(32).toString("base64url");
  const encoded = Buffer.from(
    JSON.stringify([
      "clawmuse-account-v1",
      serverId,
      "alice",
      createHash("sha256").update(token).digest("hex"),
      Date.now() + 90_000,
    ]),
  ).toString("base64url");
  const accountAuthorization = `${encoded}.${createHmac("sha256", Buffer.from(accountKey, "base64url")).update(encoded).digest("base64url")}`;
  const controller = createHostClient(endpoint, {
    clientId: "phone",
    controllerCredential: { token, accountAuthorization },
    reconnect: { enabled: false },
  });
  cleanup.push(() => controller.close());
  await controller.connect();
  expect((await controller.getRemoteAccessState()).state.canManage).toBe(true);
  await expect(controller.bindClawMuseAccount("bob")).rejects.toThrow("local owner");
  const state = (await local.getRemoteAccessState()).state;
  expect(state.controllers).toHaveLength(1);
  expect(state.controllers[0]!.status).toBe("authorized");
  await local.createRemoteAccessInvitation();
  await controller.ping({ timeoutMs: 2000 });
  await controller.close();
  const returning = createHostClient(endpoint, {
    clientId: "phone",
    controllerCredential: { token },
    reconnect: { enabled: false },
  });
  cleanup.push(() => returning.close());
  await returning.connect();
  expect((await returning.getRemoteAccessState()).state.canManage).toBe(true);
  await local.revokeRemoteController(state.controllers[0]!.id);
  await expect.poll(() => returning.isConnected, { timeout: 10_000 }).toBe(false);
  const replay = createHostClient(endpoint, {
    clientId: "replay",
    controllerCredential: { token, accountAuthorization },
    reconnect: { enabled: false },
  });
  cleanup.push(() => replay.close());
  await expect(replay.connect()).rejects.toThrow();
});
