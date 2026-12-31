import { computed, inject, Injectable } from '@angular/core';
import type { Signal } from '@angular/core';
import { PI_VIEW_FIELD_TOKEN } from '@piying/view-angular';
import { AclSourceService } from '../../../service/acl-source.service';
import type { SourceOption } from '../../source-picker/type';
import type { PickCtx, PickerSources } from '../../../acl/sources';
import { chipValues, createSourceListDefine, sourceOptions } from '../../../acl/sources';

/**
 * Picker data for the View form. Everything is derived once into `sources$$` (users, the group /
 * host / tagOwners keys typed in the form, device ips/routes), and each picker position reads its
 * options from the shared `sourceOptions` definition in src/app/acl — the form has no local copy.
 */
@Injectable()
export class AclService {
  #field$$ = inject(PI_VIEW_FIELD_TOKEN);
  #aclSource = inject(AclSourceService);

  #section(key: 'groups' | 'hosts' | 'tagOwners') {
    return this.#field$$().get([key])!.form.control!.value$$() as Record<string, unknown>;
  }

  /** The form's own definitions merged with the live node list */
  sources$$ = computed<PickerSources>(() => {
    const nodes = this.#aclSource.getNodeList$.value();
    const tags = new Set<string>();
    const cidrs = new Set<string>();
    nodes.forEach((n) => {
      n.tags?.forEach((t) => t.startsWith('tag:') && tags.add(t));
      n.ipAddresses?.forEach((ip) => cidrs.add(ip));
      n.subnetRoutes?.forEach((r) => cidrs.add(r));
      n.approvedRoutes?.forEach((r) => cidrs.add(r));
      n.availableRoutes?.forEach((r) => cidrs.add(r));
    });
    Object.keys(this.#section('tagOwners') ?? {}).forEach((t) => tags.add(t));
    return {
      // v0.29 tagged-devices pseudo user (tag:xxx) cannot be a group/tagOwner member, backend rejects it
      users: this.#aclSource
        .user$.value()
        .map((u) => u.name ?? '')
        .filter((u) => !!u && u !== 'tagged-devices' && !u.startsWith('tag:')),
      groups: Object.keys(this.#section('groups') ?? {}),
      tags: [...tags],
      hosts: Object.entries(this.#section('hosts') ?? {}) as [string, string][],
      cidrs: [...cidrs].sort(),
    };
  });

  /** Options per picker position, cached signals (dynamic: follow form edits + the node list) */
  opts: Record<PickCtx, Signal<SourceOption[]>> = PICK_CTXS.reduce(
    (acc, ctx) => {
      acc[ctx] = computed(() => sourceOptions(ctx, this.sources$$()));
      return acc;
    },
    {} as Record<PickCtx, Signal<SourceOption[]>>,
  );

  /**
   * Flat value list per position. `editable-select` takes string options (a SourceOption category
   * object renders as `[object Object]`), so every editable-select field reads its suggestions here.
   */
  flat: Record<PickCtx, Signal<string[]>> = PICK_CTXS.reduce(
    (acc, ctx) => {
      acc[ctx] = computed(() => chipValues(ctx, this.sources$$()));
      return acc;
    },
    {} as Record<PickCtx, Signal<string[]>>,
  );

  /** addDefine for a picker position: options are read from this field's AclService */
  addDefine(ctx: PickCtx, usePort?: boolean) {
    return createSourceListDefine(() => this.opts[ctx](), usePort);
  }
}

const PICK_CTXS: PickCtx[] = [
  'acl-src',
  'acl-dst',
  'ssh-src',
  'ssh-dst',
  'ssh-users',
  'nodeattr-target',
  'grant-src',
  'grant-dst',
  'grant-via',
  'grant-ip',
  'grant-app',
  'group-member',
  'tagowner',
  'approver',
];
