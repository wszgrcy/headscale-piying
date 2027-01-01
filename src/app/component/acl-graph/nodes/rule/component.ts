import { ChangeDetectionStrategy, Component, computed, inject, input, output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { OverlaySelect } from '../../../overlay-select/component';
import { ToastService } from '../../../../service/toast.service';
import type { XYNode } from '../../../xyflow/types';
import type { RuleData } from '../../graph';
import {
  CAP_OPTIONS,
  PROTO_OPTIONS,
  isApproverValue,
  isCapName,
  isIpOrCidr,
  isProtoValue,
  isSshUserValue,
  isValidIpPort,
} from '../../../../acl';
import type { Sec } from '../../../../acl';

/**
 * Rule node: one card per section (acl / ssh / grant / nodeAttr / autoApprover).
 * src/dst stay graph edges; the card carries section-specific chips (proto for acl,
 * users for ssh, ip/app/via for grant, attr for nodeAttr). All edits emit events;
 * policy write-back is handled by the outer AclGraphFCC.
 */
@Component({
  selector: 'acl-rule-node',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [OverlaySelect, FormsModule],
  templateUrl: './component.html',
  styleUrl: './component.css',
})
export class AclRuleNode {
  readonly node = input.required<XYNode>();
  /** Per-section chip picker options, supplied by the outer component */
  readonly chipOptions = input<Record<Sec, string[]>>({} as Record<Sec, string[]>);
  /** Cidr suggestions for route approval nodes (existing route keys + device cidrs) */
  readonly cidrOptions = input<string[]>([]);
  /** Change the cidr key of a route approval entry (outer component moves routes[old] to routes[new]) */
  readonly editCidr = output<{ key: string; cidr: string }>();
  /** Add protocol (selectable only when unconfigured): outer component writes to the group's leading entry */
  readonly addProto = output<{ index: number; proto: string }>();
  /** Remove protocol chip */
  readonly removeProto = output<{ index: number; proto: string }>();
  /** Add a section chip (the outer component infers users / ip / app / via / attr from the value) */
  readonly addChip = output<{ sec: Sec; key: string; chip: string }>();
  /** Remove a section chip, field is the section key it lives under */
  readonly removeChip = output<{ sec: Sec; key: string; chip: string; field: 'chips' | 'app' | 'via' }>();
  /** ssh action switch (accept / check) */
  readonly setAction = output<{ key: string; action: string }>();
  /** ssh checkPeriod dialog */
  readonly editPeriod = output<{ key: string }>();

  readonly protoOptions = PROTO_OPTIONS;
  readonly sshActions = ['accept', 'check'];

  private readonly toast = inject(ToastService);

  protected readonly d = computed(() => this.node().data as RuleData);

  /** overlay-select acceptance gate: protocol name, protocol number 0-255, or '*' */
  protected readonly protoGuard = (p: string): boolean => {
    if (isProtoValue(p)) return true;
    this.toast.add(
      $localize`:@@app.acl-graph.proto-rule:⚠️ proto must be 0-255 or a protocol name (e.g. tcp)`,
    );
    return false;
  };

  /** Accept gate for route cidr: IPv4/IPv6 address or CIDR */
  protected readonly cidrGuard = (cidr: string): boolean => {
    if (!isIpOrCidr(cidr)) {
      this.toast.add(
        $localize`:@@app.acl-graph.route-cidr-rule:⚠️ route cidr must be an IPv4/IPv6 address or CIDR (e.g. 10.0.0.0/24)`,
      );
      return false;
    }
    return true;
  };

  protected readonly secLabel = (d: RuleData): string => {
    switch (d.sec) {
      case 'acl':
        return $localize`:@@app.acl-graph.rule-label:📜 Rule #${d.index + 1}:index:`;
      case 'ssh':
        return $localize`:@@app.acl-graph.ssh-label:🔒 SSH #${Number(d.key) + 1}:index:`;
      case 'grant':
        return $localize`:@@app.acl-graph.grant-label:🎯 Grant #${Number(d.key) + 1}:index:`;
      case 'nodeattr':
        return $localize`:@@app.acl-graph.attr-label:⚡ Attrs #${Number(d.key) + 1}:index:`;
      default:
        return d.key === 'exitNode'
          ? $localize`:@@app.acl-graph.exit-node-label:✅ Exit node approval`
          : $localize`:@@app.acl-graph.route-label:✅ Route`;
    }
  };

  protected readonly chipPlaceholder = (sec: Sec): string =>
    sec === 'ssh'
      ? $localize`:@@app.acl-graph.placeholder-user:+ 👥 user`
      : sec === 'grant'
        ? $localize`:@@app.acl-graph.placeholder-ip-cap:+ 🌐 ip / cap`
        : sec === 'aa'
          ? $localize`:@@app.acl-graph.placeholder-approver:+ 👤 approver`
          : $localize`:@@app.acl-graph.placeholder-cap:+ ⚡ cap`;

  /** Accept gate per section, using the shared value rules of the policy language */
  protected readonly chipGuard = (chip: string): boolean => {
    const sec = this.d().sec;
    if (!chip) return false;
    if (sec === 'ssh') {
      const ok = isSshUserValue(chip);
      if (!ok) this.toast.add($localize`:@@app.acl-graph.ssh-user-rule:⚠️ ssh users must be user@ / tag: / group: / autogroup:nonroot`);
      return ok;
    }
    if (sec === 'aa') {
      const ok = isApproverValue(chip);
      if (!ok) this.toast.add($localize`:@@app.acl-graph.approver-rule:⚠️ approver must be user@ / group: / tag:`);
      return ok;
    }
    if (sec === 'grant') {
      const ok = isCapName(chip) || chip.startsWith('tag:') || isValidIpPort(chip);
      if (!ok)
        this.toast.add(
          $localize`:@@app.acl-graph.grant-chip-rule:⚠️ grant chips: ip is protocol:port (e.g. tcp:80,443 / *), cap is tailscale.com/cap/x, via is tag:`,
        );
      return ok;
    }
    const ok = CAP_OPTIONS.includes(chip) || isCapName(chip);
    if (!ok)
      this.toast.add(
        $localize`:@@app.acl-graph.cap-rule:⚠️ capability name: letters/digits/-/_ or domain/path`,
      );
    return ok;
  };

  /** A chip value is an app capability when it looks like a cap name (grant: tailscale.com/... or slash form) */
  protected readonly isAppChip = (chip: string): boolean =>
    CAP_OPTIONS.includes(chip) || chip.includes('/');
}
