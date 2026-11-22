import { FabricBoolean } from '@this/data-model';

describe('FabricBoolean', () => {
  describe('the model method `op !`', () => {
    test('is the logical "not"', () => {
      expect(FabricBoolean.TRUE['_model_op !']()).toBe(FabricBoolean.FALSE);
      expect(FabricBoolean.FALSE['_model_op !']()).toBe(FabricBoolean.TRUE);
    });

    test('takes no arguments', () => {
      expect(FabricBoolean.prototype['_model_op !'].length).toBe(0);
    });
  });
});
