import { FabricUnavailable } from '@this/data-model';
import { FabrivalArgumentError, FabrivalRuntimeError } from '@this/error';

describe('FabricUnavailable', () => {
  test('transient reasons carry nothing else', () => {
    const v = new FabricUnavailable('pending');
    expect(v.reason).toBe('pending');
    expect(v._model_reason.value).toBe('pending');
    expect(v.errorKind).toBeNull();
    expect(v.errorMessage).toBeNull();
    expect(() => v._model_errorKind).toThrow(FabrivalRuntimeError);
    expect(() => v._model_errorMessage).toThrow(FabrivalRuntimeError);
    expect(v.equals(new FabricUnavailable('pending'))).toBe(true);
    expect(v.equals(new FabricUnavailable('syncing'))).toBe(false);
  });

  test('`error` carries a kind and maybe a message', () => {
    const v = new FabricUnavailable('error', 'network');
    expect(v.errorKind).toBe('network');
    expect(v._model_errorKind.value).toBe('network');
    expect(v.errorMessage).toBeNull();
    expect(() => v._model_errorMessage).toThrow(FabrivalRuntimeError);
    const w = new FabricUnavailable('error', 'network', 'x');
    expect(w.errorMessage).toBe('x');
    expect(w._model_errorMessage.value).toBe('x');
    expect(v.equals(w)).toBe(false);
    expect(w.equals(new FabricUnavailable('error', 'network', 'x'))).toBe(true);
  });

  test.each`
    args
    ${['bogus']}
    ${['Pending']}
    ${['pending', 'network']}
    ${['pending', null, 'x']}
    ${['error']}
    ${['error', null, 'x']}
    ${['error', 'bogus']}
    ${[1]}
  `('throws an argument error for $args', ({ args }) => {
    expect(() => new FabricUnavailable(...args)).toThrow(FabrivalArgumentError);
  });
});
