import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

// The tests import the COMPILED package (`dist/`) — `SystemRole` is a TS enum,
// so this runs against the same artifact the API and the UI consume. Build with
// `pnpm --filter @rbac/shared build` (the `pretest` script does it for you).
import {
  outranks,
  hasPermission,
  hasAnyPermission,
  hasAllPermissions,
  effectivePermissions,
} from '../dist/utils/permission.util.js';
import { SystemRole } from '../dist/constants/roles.constant.js';
import {
  ROLE_PERMISSIONS,
  permissionsForRole,
} from '../dist/constants/role-permissions.constant.js';
import {
  ALL_PERMISSIONS,
  SystemPermissions,
} from '../dist/constants/permissions.constant.js';

const { OWNER, ADMIN, AUDITOR, MEMBER } = SystemRole;

// ===========================================================================
// The headline invariant: an actor can never act on an equal or higher rank.
// ===========================================================================

describe('outranks — the rank-limited delegation rule', () => {
  const cases = [
    [OWNER, ADMIN, true],
    [OWNER, AUDITOR, true],
    [OWNER, MEMBER, true],
    [ADMIN, AUDITOR, true],
    [ADMIN, MEMBER, true],
    [AUDITOR, MEMBER, true],
    // equal ranks never outrank
    [OWNER, OWNER, false],
    [ADMIN, ADMIN, false],
    [AUDITOR, AUDITOR, false],
    [MEMBER, MEMBER, false],
    // nobody outranks a higher rank
    [ADMIN, OWNER, false],
    [AUDITOR, OWNER, false],
    [AUDITOR, ADMIN, false],
    [MEMBER, OWNER, false],
    [MEMBER, ADMIN, false],
    [MEMBER, AUDITOR, false],
  ];

  for (const [actor, target, expected] of cases) {
    test(`${actor} outranks ${target} === ${expected}`, () => {
      assert.equal(outranks(actor, target), expected);
    });
  }

  test('the relation is irreflexive — no role outranks itself', () => {
    for (const role of [OWNER, ADMIN, AUDITOR, MEMBER]) {
      assert.equal(outranks(role, role), false, `${role} must never outrank itself`);
    }
  });

  test('no role outranks OWNER (the root of trust)', () => {
    for (const role of [OWNER, ADMIN, AUDITOR, MEMBER]) {
      assert.equal(outranks(role, OWNER), false, `${role} must never outrank OWNER`);
    }
  });

  test('the relation is transitive on a strict chain', () => {
    assert.equal(outranks(OWNER, ADMIN) && outranks(ADMIN, MEMBER) && outranks(OWNER, MEMBER), true);
  });
});

// ===========================================================================
// hasPermission / hasAnyPermission / hasAllPermissions
// ===========================================================================

describe('hasPermission — OWNER override and default-deny', () => {
  test('OWNER holds every permission, even with an empty grant list', () => {
    const owner = { role: OWNER, permissions: [] };
    for (const permission of ALL_PERMISSIONS) {
      assert.equal(hasPermission(owner, permission), true, `OWNER must hold ${permission}`);
    }
  });

  test('a non-owner with no grants is denied everything (default-deny)', () => {
    const member = { role: MEMBER, permissions: [] };
    for (const permission of ALL_PERMISSIONS) {
      assert.equal(hasPermission(member, permission), false, `MEMBER must not hold ${permission}`);
    }
  });

  test('a grant is honoured when present and denied when absent', () => {
    const subject = { role: AUDITOR, permissions: [SystemPermissions.AUDIT_READ] };
    assert.equal(hasPermission(subject, SystemPermissions.AUDIT_READ), true);
    assert.equal(hasPermission(subject, SystemPermissions.USERS_WRITE), false);
  });
});

describe('hasAnyPermission / hasAllPermissions', () => {
  test('any: one matching grant is enough', () => {
    const subject = { role: AUDITOR, permissions: [SystemPermissions.USERS_READ] };
    assert.equal(
      hasAnyPermission(subject, [SystemPermissions.USERS_WRITE, SystemPermissions.USERS_READ]),
      true
    );
    assert.equal(
      hasAnyPermission(subject, [SystemPermissions.USERS_WRITE, SystemPermissions.USERS_DELETE]),
      false
    );
  });

  test('all: every listed grant is required', () => {
    const subject = {
      role: ADMIN,
      permissions: [SystemPermissions.USERS_READ, SystemPermissions.USERS_WRITE],
    };
    assert.equal(
      hasAllPermissions(subject, [SystemPermissions.USERS_READ, SystemPermissions.USERS_WRITE]),
      true
    );
    assert.equal(
      hasAllPermissions(subject, [SystemPermissions.USERS_READ, SystemPermissions.USERS_DELETE]),
      false
    );
  });

  test('any/all: an empty requirement list is denied for a non-owner (fail-closed)', () => {
    const subject = { role: MEMBER, permissions: [] };
    // `hasAllPermissions` returns false for an empty requirement list — an empty
    // requirement is treated as "nothing granted", not "everything allowed".
    assert.equal(hasAllPermissions(subject, []), false);
    assert.equal(hasAnyPermission(subject, []), false);
  });

  test('OWNER short-circuits both helpers even with no grants', () => {
    const owner = { role: OWNER, permissions: [] };
    assert.equal(hasAnyPermission(owner, [SystemPermissions.USERS_DELETE]), true);
    assert.equal(hasAllPermissions(owner, ALL_PERMISSIONS), true);
  });
});

// ===========================================================================
// Role → permission mapping
// ===========================================================================

describe('permissionsForRole — the granted sets are monotonic and role-specific', () => {
  test('OWNER holds ALL_PERMISSIONS', () => {
    assert.deepEqual([...permissionsForRole(OWNER)].sort(), [...ALL_PERMISSIONS].sort());
  });

  test('no role holds a permission that is not in ALL_PERMISSIONS', () => {
    for (const role of [OWNER, ADMIN, AUDITOR, MEMBER]) {
      for (const permission of permissionsForRole(role)) {
        assert.ok(ALL_PERMISSIONS.includes(permission), `${role} has unknown permission ${permission}`);
      }
    }
  });

  test('AUDITOR holds no mutating grant (read-only observer)', () => {
    const mutating = [
      SystemPermissions.USERS_WRITE,
      SystemPermissions.USERS_DELETE,
      SystemPermissions.INVITATIONS_CREATE,
      SystemPermissions.INVITATIONS_REVOKE,
    ];
    for (const permission of mutating) {
      assert.equal(
        permissionsForRole(AUDITOR).includes(permission),
        false,
        `AUDITOR must not hold ${permission}`
      );
    }
  });

  test('ADMIN never holds destructive or owner-only grants', () => {
    for (const permission of [SystemPermissions.USERS_DELETE]) {
      assert.equal(permissionsForRole(ADMIN).includes(permission), false);
    }
  });

  test('MEMBER holds only the read grant', () => {
    assert.deepEqual(permissionsForRole(MEMBER), [SystemPermissions.USERS_READ]);
  });

  test('each role is a strict superset of the next lower role', () => {
    const superset = (high, low) =>
      permissionsForRole(low).every((p) => permissionsForRole(high).includes(p));
    assert.ok(superset(OWNER, ADMIN), 'OWNER must include everything ADMIN has');
    assert.ok(superset(ADMIN, AUDITOR), 'ADMIN must include everything AUDITOR has');
    assert.ok(superset(AUDITOR, MEMBER), 'AUDITOR must include everything MEMBER has');
  });

  test('permissionsForRole returns a fresh mutable array (callers cannot poison the map)', () => {
    const first = permissionsForRole(MEMBER);
    first.push(SystemPermissions.USERS_DELETE);
    assert.equal(permissionsForRole(MEMBER).includes(SystemPermissions.USERS_DELETE), false);
    assert.equal(ROLE_PERMISSIONS[MEMBER].includes(SystemPermissions.USERS_DELETE), false);
  });
});

describe('effectivePermissions', () => {
  test('OWNER resolves to the full set regardless of the subject grant list', () => {
    const owner = { role: OWNER, permissions: [] };
    assert.deepEqual([...effectivePermissions(owner)].sort(), [...ALL_PERMISSIONS].sort());
  });

  test('a non-owner resolves to exactly what it was granted', () => {
    const subject = { role: AUDITOR, permissions: [SystemPermissions.AUDIT_READ] };
    assert.deepEqual(effectivePermissions(subject), [SystemPermissions.AUDIT_READ]);
  });

  test('the returned list is a copy, not the caller array', () => {
    const granted = [SystemPermissions.AUDIT_READ];
    const subject = { role: AUDITOR, permissions: granted };
    const effective = effectivePermissions(subject);
    effective.push(SystemPermissions.USERS_WRITE);
    assert.deepEqual(granted, [SystemPermissions.AUDIT_READ]);
  });
});
