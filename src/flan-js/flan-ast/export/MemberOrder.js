import { AstWalk } from '#p/AstWalk';
import { ClassRefs } from '#x/ClassRefs';
import { VarRef } from '#x/VarRef';

/** @typedef {import('#p/AstPayload').FlanSpan} FlanSpan */
/** @typedef {import('#p/NameScope').NamesInScope} NamesInScope */
/** @typedef {import('#x/Class').Class} Class */
/** @typedef {import('#x/FreeVariables').FlanNode} FlanNode */
/** @typedef {import('#x/Function').Function} FlanFunction */

/**
 * @typedef {{ isStatic: boolean, node: FlanNode, start: number }} MemberPart
 * A part of a class's code: whether it is static code, its node, and where the
 * member starts which it is of.
 */

/**
 * @typedef {{ message: string, span: FlanSpan }} MemberOrderProblem
 * An early use of a member's name: what is wrong with it, and where it is.
 */

/**
 * @typedef {{ isStatic: boolean, isVariable: boolean, name: string,
 *   start: number, what: string }} Member
 * A member which a class's code uses by name: whether it is static, whether it
 * is a variable, its name, where it starts, and what it is, as a message states
 * that.
 */

/**
 * @typedef {{ member: Member, ender: ?Member }} ScopedMember
 * A member, and the variable which its scope reaches back to: it is in scope in
 * the members which start after that one does. This is the variable itself; or
 * for a helper function or a member class, the last variable before it, or
 * `null` if there is none.
 */

/**
 * The check that a class's code uses only the members which are in scope where
 * it is written (see the manual's page on classes):
 *
 * * A variable is in scope after its declaration.
 * * A helper function or a member class is in scope in its run, which is the
 *   members around it with no variable among them, and after that.
 *
 * A name of the other side of the class, which the code may not use at all, is
 * not for this to find.
 *
 * These rules are of a class's text: a `Class` node does not have the order of
 * its members of different kinds. So it is for the parser to call this, with
 * where each part of the class's code is.
 */
export class MemberOrder {
  // @defaultConstructor

  //
  // Static members
  //

  /**
   * Finds the early uses of a class's members in its code.
   *
   * @param {Class} node The class, each of whose members has a span.
   * @param {ReadonlyArray<MemberPart>} parts The parts of its code.
   * @param {?FlanFunction} construct The constructor which is one of the parts,
   *   as written, or `null` if there is none. An argument of it named like an
   *   instance variable assigns that, and hides its name in the constructor.
   * @returns {Array<MemberOrderProblem>} The problems, in no particular order.
   */
  static problemsOf(node, parts, construct) {
    const members = MemberOrder.#membersOf(node);
    const last    = members.findLast(({ isVariable }) => isVariable);
    const early   = (last === undefined)
      ? []
      : parts.filter(({ start }) => start < last.start);

    // Nothing can be early unless a variable is declared after some code.
    if (early.length === 0) {
      return [];
    }

    const scoped = MemberOrder.#scopedByName(members);
    const refOf  = ClassRefs.resolverOf(node);

    /** @type {Array<MemberOrderProblem>} */
    const problems = [];

    for (const { isStatic, node: part, start } of early) {
      const note = (/** @type {string} */ verb, /** @type {string} */ name,
          /** @type {*} */ span) => {
        const found = scoped.get(name);

        if (start < (found?.ender?.start ?? -1)) {
          problems.push({
            message: MemberOrder.#messageOf(verb,
              /** @type {ScopedMember} */ (found)),
            span
          });
        }
      };
      const noteByName = (/** @type {string} */ verb,
          /** @type {string} */ name, /** @type {*} */ span) => {
        if (scoped.get(name)?.member.isStatic === isStatic) {
          note(verb, name, span);
        }
      };

      if (part === construct) {
        for (const arg of construct.args) {
          if ((arg.name !== null)
              && (scoped.get(arg.name)?.member.isVariable)) {
            noteByName('assign', arg.name, arg.span);
          }
        }
      }

      AstWalk.firstOf(part, null, new Set(), null, (n, at_unused, shadow) => {
        const names = /** @type {NamesInScope} */ (shadow);

        if (n.kind === 'call') {
          const ref = refOf(n, names);

          if ((ref !== null) && (ref.kind !== 'method')) {
            note('use', /** @type {string} */ (ref.member), n.span);
          }
        } else if (((n.kind === 'varRef') || (n.kind === 'varSet'))
            && !names.has(n.name)) {
          noteByName((n.kind === 'varRef') ? 'use' : 'assign', n.name, n.span);
        }

        return null;
      });
    }

    return problems;
  }

  /**
   * Gets the members of a class which its code uses by name, in the order of
   * the text.
   *
   * @param {Class} node The class.
   * @returns {Array<Member>} The members.
   */
  static #membersOf(node) {
    const membersOf = (/** @type {ReadonlyArray<*>} */ vars,
        /** @type {ReadonlyArray<*>} */ funcs,
        /** @type {boolean} */ isStatic) => {
      const prefix   = isStatic ? 'static ' : '';
      const variable = isStatic ? 'static variable' : 'instance variable';
      const memberOf = (/** @type {*} */ { name, span },
          /** @type {boolean} */ isVariable, /** @type {string} */ what) =>
        ({ isStatic, isVariable, name, start: span.start, what });

      return [
        ...vars.map((v) => v.memberClass
          ? memberOf(v, false, `${prefix}member class`)
          : memberOf(v, true, variable)),
        ...funcs.map((f) => memberOf(f, false, `${prefix}helper function`))
      ];
    };

    return [
      ...membersOf(node.instanceVars, node.instanceFuncs, false),
      ...membersOf(node.staticVars, node.staticFuncs, true)
    ].sort((a, b) => a.start - b.start);
  }

  /**
   * Composes the message for an early use.
   *
   * @param {string} verb What is done with the member, `use` or `assign`.
   * @param {ScopedMember} scoped The member.
   * @returns {string} The message.
   */
  static #messageOf(verb, { member, ender }) {
    const shownOf = (/** @type {Member} */ { name, what }) =>
      `${what} \`${VarRef.variableTextOf(name)}\``;
    const why     = ((ender === null) || (ender === member))
      ? ''
      : `: ${shownOf(ender)} is declared in between`;

    return `Cannot ${verb} ${shownOf(member)} before its declaration${why}.`;
  }

  /**
   * Finds how far back the scope of each member reaches.
   *
   * @param {ReadonlyArray<Member>} members The members, in the order of the
   *   text.
   * @returns {Map<string, ScopedMember>} The members, by name.
   */
  static #scopedByName(members) {
    /** @type {Map<string, ScopedMember>} */
    const result = new Map();
    /** @type {?Member} */
    let   ender  = null;

    for (const member of members) {
      if (member.isVariable) {
        ender = member;
      }

      result.set(member.name, { member, ender });
    }

    return result;
  }

  static {
    Object.freeze(this);
  }
}
