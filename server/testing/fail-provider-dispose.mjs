// Loaded with --import in isolated fixtures when SEIRA_TEST_FAIL_DISPOSE names provider instances: their disposal at
// shutdown rejects, as a provider that cannot stop would. Nothing else about the server changes.
const dataDir = process.env.SEIRA_DATA_DIR;
const named = (process.env.SEIRA_TEST_FAIL_DISPOSE ?? '').split(',').filter(Boolean);
if (!dataDir || dataDir !== process.env.HOME) throw new Error('Failing a provider disposal requires an explicitly isolated fixture');
const { ProviderRegistry } = await import('../harness/registry.ts');
const instances = ProviderRegistry.prototype.instances;
ProviderRegistry.prototype.instances = function () {
  const live = instances.call(this);
  for (const instance of live) {
    if (named.includes(instance.instanceId)) instance.dispose = () => Promise.reject(new Error('fixture: this provider cannot stop'));
  }
  return live;
};
