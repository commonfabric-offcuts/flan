import {
  FabricArray, FabricBlob, FabricBoolean, FabricChar, FabricFloat, FabricHash,
  FabricInt, FabricMessage, FabricNull, FabricPickle, FabricQuant,
  FabricRecord, FabricString, FabricSymbol, FabricUndefined
} from '@this/data-model';

/** @typedef {import('@this/data-model').BaseFabricValue} BaseFabricValue */

/**
 * A value as the class `ComparisonModel` has it, beside the value of the
 * implementation which it stands for. The two are made together, so that what
 * the model's holds never comes from a getter or method of the implementation.
 * Two of the model's are the same object just when the implementation's are the
 * same value, in the manual's sense.
 */
export class ModelValue {
  /** @type {string} The name of the type's class, or `Object` for an object. */
  type;

  /**
   * @type {string} The name of the value's class, which is {@link #type} but
   *   for an object.
   */
  className;

  /**
   * @type {*} What it holds, by its type: a JS value for a scalar, a list of
   *   numbers for a `blob`, a list of values and holes for an `array`, a list
   *   of values for what has a fixed number of parts, and a `Map` by the key's
   *   text for a `record`. For an `iota`, it is a number by which it is
   *   ordered, and for an object, a list of its class's name, a number by which
   *   classes of one name are ordered, and one by which its class's are.
   */
  content;

  /** @type {BaseFabricValue} The implementation's value. */
  fabric;

  /** @type {string} What to call the value in a report of a failure. */
  label;

  /**
   * Constructs an instance.
   *
   * @param {string} type The name of the type's class.
   * @param {*} content What it holds.
   * @param {BaseFabricValue} fabric The implementation's value.
   * @param {string} label What to call it.
   * @param {string} [className] The class's name, for an object.
   */
  constructor(type, content, fabric, label, className = type) {
    this.type      = type;
    this.content   = content;
    this.fabric    = fabric;
    this.label     = label;
    this.className = className;
    Object.freeze(this);
  }

  //
  // Static members
  //

  /**
   * @type {symbol} What stands for a hole in the content of an `array`, and in
   *   the arguments of {@link #array}.
   */
  static HOLE = Symbol('hole');

  /** @type {ModelValue} The value `null`. */
  static NULL = new ModelValue('Null', null, FabricNull.INSTANCE, 'null');

  /** @type {ModelValue} The value `undefined`. */
  static UNDEFINED =
    new ModelValue('Undefined', null, FabricUndefined.INSTANCE, 'undefined');

  /**
   * Makes an `array`.
   *
   * @param {...(ModelValue|symbol)} items The elements and {@link #HOLE}s.
   * @returns {ModelValue} The value.
   */
  static array(...items) {
    const elements = [];

    elements.length = items.length;

    items.forEach((item, index) => {
      if (item instanceof ModelValue) {
        elements[index] = item.fabric;
      }
    });

    const labels = items.map((item) => {
      return (item instanceof ModelValue) ? item.label : 'hole';
    });

    return new ModelValue('Array', items, new FabricArray(elements),
      `[${labels.join(', ')}]`);
  }

  /**
   * Makes a `blob`.
   *
   * @param {...number} bytes The bytes.
   * @returns {ModelValue} The value.
   */
  static blob(...bytes) {
    return new ModelValue('Blob', bytes, new FabricBlob(new Uint8Array(bytes)),
      `blob(${bytes})`);
  }

  /**
   * Makes a `boolean`.
   *
   * @param {boolean} value The value.
   * @returns {ModelValue} The value.
   */
  static boolean(value) {
    return new ModelValue('Boolean', value, FabricBoolean.from(value),
      `${value}`);
  }

  /**
   * Makes a `char`.
   *
   * @param {number} value The code point.
   * @returns {ModelValue} The value.
   */
  static char(value) {
    return new ModelValue('Char', value, new FabricChar(value),
      `char(${value})`);
  }

  /**
   * Makes a `float`.
   *
   * @param {number} value The value.
   * @returns {ModelValue} The value.
   */
  static float(value) {
    return new ModelValue('Float', value, new FabricFloat(value),
      `float(${Object.is(value, -0) ? '-0' : value})`);
  }

  /**
   * Makes a `hash`.
   *
   * @param {string} tag The algorithm tag.
   * @param {...number} bytes The bytes.
   * @returns {ModelValue} The value.
   */
  static hash(tag, ...bytes) {
    const parts  = [this.symbol(tag), this.blob(...bytes)];
    const fabric = new FabricHash(
      /** @type {FabricSymbol} */ (parts[0].fabric),
      /** @type {FabricBlob} */ (parts[1].fabric));

    return new ModelValue('Hash', parts, fabric, `hash(${tag}, ${bytes})`);
  }

  /**
   * Makes an `int`.
   *
   * @param {number|bigint} value The value.
   * @returns {ModelValue} The value.
   */
  static int(value) {
    return new ModelValue('Int', BigInt(value), new FabricInt(BigInt(value)),
      `${value}`);
  }

  /**
   * Makes a `message`.
   *
   * @param {string} name The name.
   * @param {Array<ModelValue>} args The positional arguments.
   * @param {{ [name: string]: ModelValue }} keywords The keyword arguments.
   * @returns {ModelValue} The value.
   */
  static message(name, args, keywords) {
    const parts  = [
      this.symbol(name), this.array(...args), this.record(keywords)
    ];
    const fabric = new FabricMessage(
      /** @type {FabricSymbol} */ (parts[0].fabric),
      /** @type {FabricArray} */ (parts[1].fabric),
      /** @type {FabricRecord} */ (parts[2].fabric));

    return new ModelValue('Message', parts, fabric,
      `#.${name}(${parts[1].label}, ${parts[2].label})`);
  }

  /**
   * Makes a `pickle`.
   *
   * @param {string} tag The type tag.
   * @param {ModelValue} payload The payload.
   * @returns {ModelValue} The value.
   */
  static pickle(tag, payload) {
    const parts  = [this.symbol(tag), payload];
    const fabric = new FabricPickle(
      /** @type {FabricSymbol} */ (parts[0].fabric), payload.fabric);

    return new ModelValue('Pickle', parts, fabric, `#${tag}(${payload.label})`);
  }

  /**
   * Makes a `quant`.
   *
   * @param {string} unit The unit.
   * @param {ModelValue} value The number, an `int` or a `float`.
   * @returns {ModelValue} The value.
   */
  static quant(unit, value) {
    const parts  = [this.symbol(unit), value];
    const fabric = new FabricQuant(
      /** @type {FabricSymbol} */ (parts[0].fabric),
      /** @type {FabricInt|FabricFloat} */ (value.fabric));

    return new ModelValue('Quant', parts, fabric,
      `#quant(${unit}: ${value.label})`);
  }

  /**
   * Makes a `record`.
   *
   * @param {{ [name: string]: ModelValue }} properties The properties.
   * @returns {ModelValue} The value.
   */
  static record(properties) {
    const entries = Object.entries(properties);
    const fabric  = new FabricRecord(entries.map(([key, value]) => {
      return [key, value.fabric];
    }));
    const labels  = entries.map(([key, value]) => `${key}: ${value.label}`);

    return new ModelValue('Record', new Map(entries), fabric,
      `{${labels.join(', ')}}`);
  }

  /**
   * Makes a `string`.
   *
   * @param {string} value The value.
   * @returns {ModelValue} The value.
   */
  static string(value) {
    return new ModelValue('String', value, new FabricString(value),
      JSON.stringify(value));
  }

  /**
   * Makes a `symbol`.
   *
   * @param {string} value Its string.
   * @returns {ModelValue} The value.
   */
  static symbol(value) {
    return new ModelValue('Symbol', value, new FabricSymbol(value),
      `@${JSON.stringify(value)}`);
  }
}
