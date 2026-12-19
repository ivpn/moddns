import React, { type JSX, useState, useRef, useEffect } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { ArrowLeft, Check, ChevronDown, Clipboard } from "lucide-react";
import { toast } from "sonner";
import modDNSLogoDarkTheme from '@/assets/logos/modDNS-dark-theme.svg';
import modDNSLogoLightTheme from '@/assets/logos/modDNS-light-theme.svg';
import { useTheme } from "@/components/theme-provider";
import AuthFooter from "@/components/auth/AuthFooter";
import { parseDnsServerLocations, firstAddress } from "@/lib/dnsServerLocations";
import { LINKS } from "@/pages/landing/links";
import { passkeyVerificationDeadline } from "@/lib/passkeyVerification";
import { STALE_FAQ_ID } from "@/pages/blocklists/staleness";

interface FAQItemProps {
    /** Anchor id; a URL with this hash opens the item and scrolls to it. */
    id?: string;
    question: string;
    answer: string | JSX.Element;
    globalToggleSignal?: number; // Used to trigger expand/collapse from parent
    globalToggleState?: boolean; // What state to set when signal changes
}

function FAQItem({ id, question, answer, globalToggleSignal, globalToggleState }: FAQItemProps) {
    const { hash, key } = useLocation();
    const [isExpanded, setIsExpanded] = useState(false);
    const [height, setHeight] = useState<string>('0px');
    const contentRef = useRef<HTMLDivElement>(null);
    const [lastSignal, setLastSignal] = useState(0);

    // React to global toggle signals
    useEffect(() => {
        if (globalToggleSignal && globalToggleSignal !== lastSignal) {
            setIsExpanded(globalToggleState || false);
            setLastSignal(globalToggleSignal);
        }
    }, [globalToggleSignal, globalToggleState, lastSignal]);

    useEffect(() => {
        const el = contentRef.current;
        if (!el) return;
        // Measure the inner content, not the wrapper: the wrapper's scrollHeight
        // never drops below its own explicit height, so it cannot shrink.
        const inner = (el.firstElementChild as HTMLElement | null) ?? el;
        setHeight(isExpanded ? `${inner.offsetHeight}px` : '0px');
        if (!isExpanded || typeof ResizeObserver === 'undefined') return;
        // The answer reflows when the viewport crosses a breakpoint; keep the
        // clipped wrapper in step with the content's real height while open.
        const observer = new ResizeObserver(() => setHeight(`${inner.offsetHeight}px`));
        observer.observe(inner);
        return () => observer.disconnect();
    }, [isExpanded]);

    useEffect(() => {
        if (!id || hash !== `#${id}`) return;
        setIsExpanded(true);
        document.getElementById(id)?.scrollIntoView({ block: 'start' });
    }, [id, hash, key]);

    const handleToggle = () => {
        setIsExpanded(!isExpanded);
    };

    return (
        <div id={id} className="mb-4 scroll-mt-24 border border-[var(--tailwind-colors-slate-light-300)] dark:border-transparent rounded-lg overflow-hidden bg-transparent dark:bg-[var(--variable-collection-surface)]">
            <button
                className="w-full p-4 text-left hover:bg-[var(--shadcn-ui-app-muted)] transition-colors duration-200 flex items-center justify-between"
                onClick={handleToggle}
            >
                <h3 className="text-xl font-semibold text-[var(--shadcn-ui-app-foreground)] pr-4">
                    {question}
                </h3>
                <span className="ml-2 flex-shrink-0">
                    <ChevronDown
                        className={`h-5 w-5 text-[var(--shadcn-ui-app-muted-foreground)] transition-transform duration-200 ${isExpanded ? 'rotate-180' : ''}`}
                    />
                </span>
            </button>
            <div
                ref={contentRef}
                style={{ height }}
                className="relative overflow-hidden transition-all duration-300 ease-in-out"
            >
                <div data-testid="faq-answer" className="p-4 pt-0 text-[var(--shadcn-ui-app-foreground)] leading-relaxed">
                    {typeof answer === 'string' ? (
                        <p>{answer}</p>
                    ) : (
                        answer
                    )}
                </div>
            </div>
        </div>
    );
}

interface FAQSectionProps {
    title: string;
    children: React.ReactNode;
    globalToggleSignal?: number;
    globalToggleState?: boolean;
}

function FAQSection({ title, children, globalToggleSignal, globalToggleState }: FAQSectionProps) {
    const enhancedChildren = React.Children.map(children, (child) => {
        if (React.isValidElement(child) && child.type === FAQItem) {
            return React.cloneElement(child as React.ReactElement<FAQItemProps>, {
                globalToggleSignal,
                globalToggleState,
            });
        }
        return child;
    });

    return (
        <div className="mb-8">
            <h2 className="text-2xl font-bold text-[var(--shadcn-ui-app-foreground)] mb-6 border-b border-[var(--shadcn-ui-app-border)] pb-2">
                {title}
            </h2>
            {enhancedChildren}
        </div>
    );
}

const FAQ_LAST_UPDATED = 'December 18, 2026';

// The base stylesheet colours every <a>; only an important utility overrides it.
const LINK_CLASS = "!underline !text-[var(--tailwind-colors-rdns-600)] hover:!text-[var(--tailwind-colors-rdns-700)]";
const CODE_CLASS = "text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]";
const TABLE_CELL_CLASS = "border border-[var(--shadcn-ui-app-border)] px-3 py-2 text-left align-top";
const TERM_CLASS = "block text-xs uppercase tracking-wide text-[var(--shadcn-ui-app-muted-foreground)]";
const VALUE_CLASS = "block min-w-0 break-all font-mono";

interface CopyRowProps {
    label: string;
    value: string;
}

/** Tap-to-copy label/value row for the narrow-screen server cards (mirrors the setup page rows). */
function CopyRow({ label, value }: CopyRowProps) {
    const [copied, setCopied] = useState(false);

    useEffect(() => {
        if (!copied) return;
        const timer = setTimeout(() => setCopied(false), 1600);
        return () => clearTimeout(timer);
    }, [copied]);

    const handleCopy = async () => {
        try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            toast.success(`${label} copied to clipboard`);
        } catch {
            toast.error('Copy failed');
        }
    };

    return (
        <button
            type="button"
            onClick={handleCopy}
            className="block w-full min-h-10 rounded-md px-2 py-1 -mx-2 text-left active:bg-[var(--shadcn-ui-app-muted)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
            <span className="sr-only">Copy </span>
            <span className="flex items-center justify-between gap-3">
                <span className={TERM_CLASS}>{label}</span>
                {copied
                    ? <Check className="h-4 w-4 shrink-0 text-[var(--tailwind-colors-rdns-600)]" aria-hidden="true" />
                    : <Clipboard className="h-4 w-4 shrink-0 text-[var(--tailwind-colors-rdns-600)]" aria-hidden="true" />}
            </span>
            <span className={VALUE_CLASS}>{value}</span>
        </button>
    );
}

export default function FAQ(): JSX.Element {
    const navigate = useNavigate();
    const location = useLocation();
    const hasHistory = location.key !== "default";
    const [toggleSignal, setToggleSignal] = useState(0);
    const [toggleState, setToggleState] = useState(false);
    const { theme } = useTheme();
    const isDarkMode = theme === 'dark';

    const toggleAllFAQs = () => {
        setToggleState(!toggleState);
        setToggleSignal(prev => prev + 1);
    };

    const supportedProtocols = (
        <div className="space-y-2">
            <ul className="list-disc pl-5 space-y-1">
                <li>DNS-over-HTTPS (DoH) - Port 443 (TCP)</li>
                <li>DNS-over-TLS (DoT) - Port 853 (TCP)</li>
                <li>DNS-over-QUIC (DoQ) - Port 853 (UDP)</li>
            </ul>
            <p>We do not offer unencrypted DNS on port 53. The modDNS address answers encrypted queries only, so it cannot serve as a bootstrap or fallback resolver in AdGuard Home, routers or similar clients; use any plain resolver for that role.</p>
        </div>
    );

    const howToCreateProfile = (
        <ol className="list-decimal pl-5 space-y-1">
            <li>At the top-right of the page, click the current profile button</li>
            <li>Click the '+ Create profile' button</li>
            <li>Give the profile a name, and click the 'Create profile' button</li>
        </ol>
    );

    const howToRenameProfile = (
        <ol className="list-decimal pl-5 space-y-1">
            <li>At the top-right of the page, click the current profile button</li>
            <li>Click to select the profile to rename</li>
            <li>Click the gear icon to the right of the profile name</li>
            <li>After entering a new name, the 'Save' button appears</li>
            <li>Click 'Save', and a confirmation appears at the bottom of the page</li>
        </ol>
    );

    const howToDeleteProfile = (
        <ol className="list-decimal pl-5 space-y-1">
            <li>At the top-right of the page, click the current profile button</li>
            <li>Click to select the profile to delete</li>
            <li>Click the gear icon to the right of the profile name</li>
            <li><strong>Important:</strong> This confirmation step is permanent, and the profile, associated logs, and settings cannot be restored</li>
        </ol>
    );

    const blocklistsInstructions = (
        <ol className="list-decimal pl-5 space-y-1">
            <li>Go to modDNS dashboard</li>
            <li>Navigate to Blocklists</li>
            <li>Enable or disable blocklists individually, or choose Enable listed after filtering lists</li>
            <li>Changes take effect immediately - note that your local DNS cache may still hold old records for some time</li>
        </ol>
    );

    const howToBlockAllQueries = (
        <ol className="list-decimal pl-5 space-y-1">
            <li>Click the 'Settings' tab on the left side of the page</li>
            <li>Under 'BLOCKLISTS', toggle the 'Default rule' from Allow to Block</li>
        </ol>
    );

    const howToAddCustomRule = (
        <div className="space-y-2">
            <p>Click the 'Custom Rules' tab on the left side of the page. Two tabs are available:</p>
            <ul className="list-disc pl-5 space-y-1">
                <li><strong>Denylist entries</strong> help block specific domains, IP addresses, or ASNs not covered by blocklists</li>
                <li><strong>Allowlist</strong> entries for domains allow them even if they appear on active blocklists, unless a more specific denylist entry matches. IP address and ASN entries only lift blocks applied after a domain resolves</li>
            </ul>
            <p>Enter a domain, IP address, or ASN in the text entry field (for example <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">AS15169</code>), then click the green '+ Add' button.</p>
        </div>
    );

    const customRulesSubdomainsInfo = (
        <div className="space-y-2">
            <p>By default, when you add a plain domain like <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">facebook.com</code> to your denylist or allowlist, it is automatically stored as <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">*.facebook.com</code>, meaning the rule applies to the domain and all its subdomains (e.g. <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">www.facebook.com</code>, <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">m.facebook.com</code>).</p>
            <p>This behavior is controlled by the <strong>'Subdomains in custom rules'</strong> setting under 'Settings' &gt; 'CUSTOM RULES':</p>
            <ul className="list-disc pl-5 space-y-1">
                <li><strong>Include</strong> (default): Plain domains are automatically expanded to include subdomains (<code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">facebook.com</code> → <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">*.facebook.com</code>)</li>
                <li><strong>Exact</strong>: Domains are stored exactly as entered. To include subdomains, you must explicitly use a wildcard (<code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">*.facebook.com</code>)</li>
            </ul>
            <p>This setting applies when you add a rule or change its value. Existing rules are not changed when you toggle the setting. IP addresses and ASNs are not affected by this setting.</p>
        </div >
    );

    const customRulesSupportedInputs = (
        <div className="space-y-2">
            <p>Custom Rules support three types of entries:</p>
            <ul className="list-disc pl-5 space-y-1">
                <li><strong>Domains</strong> (including wildcards, like <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">*.example.com</code>)</li>
                <li><strong>IP addresses</strong> (single IPv4/IPv6 addresses)</li>
                <li><strong>ASNs</strong> (for example <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">AS15169</code> or <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">15169</code>)</li>
            </ul>
            <p>ASN rules are applied to the resolved IP address (after DNS resolution), not the domain string itself.</p>
        </div >
    );

    const servicesBlockingInfo = (
        <div className="space-y-2">
            <p>The Services tab lets you block large services (for example a major platform or CDN) using a curated catalog.</p>
            <p>When you enable blocking for a service, modDNS can block:</p>
            <ul className="list-disc pl-5 space-y-1">
                <li><strong>Known domains</strong> associated with the service</li>
                <li><strong>Traffic routed via the service</strong>, based on the service's IP network ownership (ASN) when available</li>
            </ul>
            <p>If blocking a service causes issues, add the affected domains to your allowlist. IP address and ASN allowlist entries only lift blocks based on the service's network (ASN), not its known domains.</p>
        </div>
    );

    const rulePrecedenceInfo = (
        <div className="space-y-2">
            <p>When several rules match the same request, modDNS decides like this:</p>
            <ul className="list-disc pl-5 space-y-1">
                <li><strong>Domain allowlist entries beat blocklists and services.</strong> A domain allowlist entry unblocks a domain that a blocklist or a blocked service would stop.</li>
                <li><strong>If an allowlist and a denylist rule both match, the more specific rule wins.</strong> A rule for the exact domain beats a keyword rule like <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">*ads*</code>, which beats a wildcard for a parent domain like <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">*.example.com</code>. Between two rules of the same kind, the longer one wins. If both are equally specific, the allowlist wins. Rule order and groups do not matter.</li>
                <li><strong>Allowing a whole site does not override a more specific denylist entry inside it.</strong> Some other DNS services let the allowlist always win; modDNS does not: with <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">example.com</code> on your allowlist and <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">ads.example.com</code> on your denylist, <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">ads.example.com</code> is blocked. A wildcard like <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">*.example.com</code>, and any domain you add while subdomains are included, also matches <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">example.com</code> itself.</li>
                <li><strong>IP address rules beat ASN rules.</strong> Among IP and ASN rules, if any IP address in an answer is blocked, the whole answer is blocked. A matching domain allowlist entry, for the domain you query or a name it points to, still allows it.</li>
                <li><strong>A domain blocked before it is resolved stays blocked.</strong> If a denylist domain entry, a blocklist, a blocked service or a Default rule set to block stops the domain you query, IP and ASN allowlist entries cannot unblock it, because the domain is never resolved. Blocks applied after it resolves, such as a service blocked by its network (ASN), can be lifted by a matching IP address or ASN allowlist entry, as long as no IP address or ASN denylist entry matches an address in the answer.</li>
                <li><strong>Names reached through a CNAME are checked too.</strong> After a domain resolves, modDNS also checks the names it points to (CNAMEs) against your rules and blocklists, with the same most-specific rule. If a denylist entry or a blocklist blocks one of them, the answer is blocked, unless an allowlist entry for the domain you query, or an IP address or ASN allowlist entry matching the answer, allows it. An allowlist entry for any name in the chain also lets the answer through, unless a denylist entry blocks another name in the chain; blocklists are then not checked for the other names.</li>
                <li><strong>Otherwise, the default rule applies</strong> (your profile's Default rule setting).</li>
            </ul>
            <p>For example, with <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">*.example.com</code> on your denylist and <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">ok.example.com</code> on your allowlist, <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">ok.example.com</code> is allowed and everything else under <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">example.com</code> is blocked.</p>
        </div>
    );

    const migratingRulesInfo = (
        <div className="space-y-2">
            <p>Most rules carry over, but a few things work differently:</p>
            <ul className="list-disc pl-5 space-y-1">
                <li><strong>Plain domains include subdomains by default.</strong> In Pi-hole (exact entries) and in AdGuard (plain domains and hosts-file lines), <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">example.com</code> matches only that name. In modDNS it also matches every subdomain. To keep the old meaning, set 'Settings' &gt; 'CUSTOM RULES' &gt; 'Subdomains in custom rules' to Exact <strong>before</strong> you add your rules; the setting does not change rules that already exist.</li>
                <li><strong>A wildcard also matches the domain itself.</strong> <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">*.example.com</code> matches <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">example.com</code> as well as its subdomains, unlike Control D.</li>
                <li><strong>The more specific rule wins.</strong> If you allow a whole site and deny one subdomain, that subdomain is blocked, even where your previous service let the allowlist win.</li>
                <li><strong>Add domain names only.</strong> A pasted hosts-file line such as <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">0.0.0.0 example.com</code> is added as two entries, the address and the domain; delete the address entry. Adblock rules such as <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">||example.com^</code> are not supported; enter <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">example.com</code> instead.</li>
            </ul>
        </div>
    );

    const wildcardRules = (
        <div className="space-y-2">
            <p><code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">*.ads-example.com</code> or <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">.ads-example.com</code> matches <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">ads-example.com</code> plus any subdomain, such as <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">ads1.ads-example.com</code> and <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">ads2.ads-example.com</code>.</p>
            <p><code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">ads.*</code> matches any domain starting with that label (for example <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">ads.com</code>, <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">ads.co.uk</code>, <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">ads.us</code>), but does not match subdomains such as <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">www.ads.com</code>.</p>
            <p><code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">*ads*</code> matches any domain that contains that fragment anywhere, including <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">ads.com</code>, <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">www.ads.com</code>, <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">exampleads.com</code>, and <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">cdn.exampleads.net</code>.</p>
            <p>There are two separate subdomain settings in 'Settings':</p>
            <ul className="list-disc pl-5 space-y-1">
                <li><strong>'BLOCKLISTS' &gt; 'Subdomains in blocklists'</strong> (default: Block) controls whether subdomains of domains on enabled blocklists are also blocked. For example, if a blocklist contains <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">ads-example.com</code>, this setting determines whether <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">ads1.ads-example.com</code> is also blocked.</li>
                <li><strong>'CUSTOM RULES' &gt; 'Subdomains in custom rules'</strong> (default: Include) controls whether new custom rules automatically include subdomains. When set to Include, adding <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">example.com</code> is stored as <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">*.example.com</code>, matching the domain and all its subdomains. When set to Exact, the rule matches only the exact domain entered.</li>
            </ul>
            <p>You can always use explicit wildcards (e.g. <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">*.example.com</code>) regardless of the setting.</p>
        </div>
    );

    const dotRules = (
        <ul className="list-disc pl-5 space-y-1">
            <li>A leading dot is treated the same as a prefix wildcard (for example <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">.ads-example.com</code> matches like <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">*.ads-example.com</code>)</li>
            <li>A trailing dot is stripped and ignored</li>
        </ul>
    );

    const ipAddressRules = (
        <div className="space-y-2">
            <p>You don't need to add them all. If any address in an answer matches an IP address on your denylist, the whole answer is blocked, unless the domain is on your allowlist. Answers can change between queries, so to block a domain reliably, add the domain itself.</p>
            <p>IP address ranges are not supported. Using a dash/hyphen/- between two IP addresses is not supported. CIDR notation is not supported.</p>
            <p>Wildcards (*) are not supported for IP addresses at the moment.</p>
        </div>
    );

    const howToCheckIfModDNSIsWorking = (
        <ol className="list-decimal pl-5 space-y-1">
            <li>View the connection status displayed in the header of the modDNS web application</li>
            <li>Visit a known ad-heavy website and see if ads are blocked</li>
            <li>Check your Query Logs for recent activity</li>
            <li>Use <a href="https://www.dnsleaktest.com" target="_blank" rel="noopener noreferrer" className={LINK_CLASS}><code className="px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">dnsleaktest.com</code></a> to verify you're using modDNS servers</li>
            <li>Try accessing a test domain that should be blocked</li>
        </ol>
    );

    const whyWebsitesAreNotWorking = (
        <div className="space-y-2">
            <p>This usually means a domain is being blocked by your enabled blocklists:</p>
            <ol className="list-decimal pl-5 space-y-1">
                <li>Check your Query Logs to see what's being blocked</li>
                <li>Add specific domains to your allowlist via Custom Rules</li>
                <li>Try disabling aggressive blocklists temporarily</li>
                <li>Contact support if issues persist</li>
            </ol>
        </div>
    );

    const dnsEnv = (import.meta as ImportMeta).env;
    const dnsDomain = dnsEnv.VITE_DNS_SERVER_DOMAIN || 'dns.moddns.net';
    const serverLocations = parseDnsServerLocations(dnsEnv.VITE_DNS_SERVER_LOCATIONS, dnsDomain);
    const anycastRow = {
        city: 'Anycast (default)',
        hostname: dnsDomain,
        ipv4: firstAddress(dnsEnv.VITE_DNS_SERVER_IP_ADDRESSES),
        ipv6: firstAddress(dnsEnv.VITE_DNS_SERVER_IPV6_ADDRESSES),
    };
    const serverRows = [anycastRow, ...serverLocations];
    const showIpv6Column = serverRows.some(row => row.ipv6);

    const canIChooseServer = (
        <div className="space-y-2">
            <p>By default, modDNS uses anycast routing to automatically direct your queries to the nearest server. In most cases, this gives you the lowest latency and automatic failover without any configuration.</p>
            <p>Each server location also has a location-specific hostname and its own IP addresses that can be used directly if you want to pin your queries to a specific server. This can help if queries are slow or time out with the default anycast setup, for example when you connect through a VPN server in another region and anycast routes you to a distant location.</p>
            <p>Note: if you opt to use a specific endpoint directly, in case of maintenance of the server resolutions will stop. Unless you have a very good reason to pick this option, we recommend going with the default anycast setup.</p>
            {serverLocations.length > 0 && (
                <div className="space-y-2">
                    <p>Currently available locations:</p>
                    <ul className="lg:hidden space-y-2">
                        {serverRows.map(row => (
                            <li key={row.hostname} className="rounded-md border border-[var(--shadcn-ui-app-border)] p-3 text-sm">
                                <p className="font-medium">{row.city}</p>
                                <div className="mt-1 space-y-0.5">
                                    <CopyRow label="Hostname" value={row.hostname} />
                                    {row.ipv4 && <CopyRow label="IPv4" value={row.ipv4} />}
                                    {row.ipv6 && <CopyRow label="IPv6" value={row.ipv6} />}
                                </div>
                            </li>
                        ))}
                    </ul>
                    <div className="hidden lg:block overflow-x-auto">
                        <table className="w-full border-collapse text-sm">
                            <thead>
                                <tr>
                                    <th className={TABLE_CELL_CLASS}>Location</th>
                                    <th className={TABLE_CELL_CLASS}>Hostname</th>
                                    <th className={TABLE_CELL_CLASS}>IPv4</th>
                                    {showIpv6Column && <th className={TABLE_CELL_CLASS}>IPv6</th>}
                                </tr>
                            </thead>
                            <tbody>
                                {serverRows.map(row => (
                                    <tr key={row.hostname}>
                                        <td className={`${TABLE_CELL_CLASS} whitespace-nowrap`}>{row.city}</td>
                                        <td className={`${TABLE_CELL_CLASS} font-mono whitespace-nowrap`}>{row.hostname}</td>
                                        <td className={`${TABLE_CELL_CLASS} font-mono whitespace-nowrap`}>{row.ipv4 ?? '-'}</td>
                                        {showIpv6Column && <td className={`${TABLE_CELL_CLASS} font-mono whitespace-nowrap`}>{row.ipv6 ?? '-'}</td>}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                    <p>To use a location-specific endpoint, prepend your Profile ID to the server hostname. For example, if your Profile ID is <code className={CODE_CLASS}>abc123</code> and you want to use the {serverLocations[0]?.city} server, configure your DNS-over-TLS/QUIC hostname as <code className={CODE_CLASS}>abc123.{serverLocations[0]?.hostname}</code>.</p>
                    <p>Some clients (Apple configuration profiles, routers, systemd-resolved, stubby) also ask for the server's IP address alongside the hostname. In that case use the IPv4 or IPv6 address listed for the <strong>same location</strong>. If you enter the anycast address there, your queries are still routed by anycast regardless of the hostname.</p>
                </div>
            )}
            <p>Your filtering settings, blocklists, and custom rules are synchronized across all servers, so your experience is identical regardless of which server handles your query.</p>
        </div>
    );

    const howToGetModDNS = (
        <div className="space-y-2">
            <p>modDNS is included in the IVPN Plus and IVPN Pro Suite plans. There is no standalone modDNS subscription, and it is not part of the IVPN Standard plan. See <a href={LINKS.pricing} target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>ivpn.net/pricing</a> for current plans.</p>
            <p>Once you have an eligible IVPN plan, start modDNS from your IVPN account area. IVPN sends you to a one-time signup link where you create your modDNS login with an email and password or a passkey. Your modDNS access then follows your IVPN subscription automatically.</p>
        </div>
    );

    const staleBlocklists = (
        <div className="space-y-2">
            <p>The blocklists you can enable in modDNS are maintained by independent projects. We check every list for changes automatically. If a list's content hasn't changed for longer than is normal for that list, it is marked Stale. Each list has its own expectation: large ad and tracker lists change daily, while some category lists change only a few times a year.</p>
            <p>A Stale list keeps working. It stays enabled in your profiles and still blocks every domain it contains, so you don't need to do anything. If you would like more coverage in the same area, you can enable an additional list next to it.</p>
            <p>The label disappears automatically when the list is updated again. We review our blocklist sources regularly.</p>
        </div>
    );

    const passkeyVerification = (
        <div className="space-y-2">
            <p>A passkey signs you in without a password or a 2FA code, so your device or security key has to confirm it's really you, with a PIN, fingerprint, face or device password. This check stays on your device and is never sent to modDNS.</p>
            <p>New passkeys always ask for it. From {passkeyVerificationDeadline()}, every passkey sign-in must ask for it too. Until you update a passkey that doesn't, you see a notice in the app and the passkey is marked "Needs PIN or biometric" in Account Preferences.</p>
            <p><strong>Nothing to do for passkeys on Apple devices (iCloud Keychain), in Google Password Manager or in Windows Hello.</strong> They already ask for your fingerprint, face or device password.</p>
            <p><strong>Security key (a USB or NFC key, such as a YubiKey): set a PIN.</strong> The PIN is stored on the key itself. You can set it with the key maker's app, with Windows or with Chrome: they all do the same thing, so use whichever you have.</p>
            <ol className="list-decimal pl-6 space-y-1">
                <li>Plug in the key, or hold it to your phone or NFC reader.</li>
                <li>Set a PIN with one of these:
                    <ul className="list-disc pl-6 space-y-1">
                        <li>The key maker's app. For a YubiKey: Yubico Authenticator on a computer or Android phone &gt; Passkeys &gt; Set PIN (<a href="https://docs.yubico.com/software/yubikey/tools/authenticator/auth-guide/fido2.html" target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>Yubico's guide</a>)</li>
                        <li>Windows: Settings &gt; Accounts &gt; Sign-in options &gt; Security Key &gt; Manage &gt; Add (<a href="https://support.microsoft.com/en-us/account-billing/sign-in-to-your-account-with-a-security-key-b23a2a45-6ab8-4c86-9f22-bcadf60235aa" target="_blank" rel="noopener noreferrer" className={LINK_CLASS}>Microsoft's guide</a>)</li>
                        <li>Chrome on macOS, Linux or ChromeOS: Settings &gt; Privacy and security &gt; Security &gt; Manage security keys &gt; Create a PIN</li>
                    </ul>
                </li>
                <li>Sign out of modDNS and sign in again with the key. The notice disappears.</li>
            </ol>
            <p>Setting a PIN keeps the passkeys on your key. Don't choose "Reset": it erases every passkey on the key, for all websites. Pick a PIN you will remember: after too many wrong tries the key locks and can only be reset. Once set, the PIN can only be removed by resetting the key, and other websites may ask for it too.</p>
            <p><strong>If the notice stays</strong> after you sign in again with the passkey, add a new passkey in Account Preferences and delete the old one. You can also set a password, so you can always sign in without a passkey.</p>
        </div>
    );

    const qnameMinimisation = (
        <div className="space-y-2">
            <p>Yes. When a resolver looks up a name, it walks the DNS hierarchy from the root servers down. Without QNAME minimisation it repeats the full name (for example <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">mail.example.com</code>) to every server on that path, so the root and top-level-domain servers learn which hosts you visit. With QNAME minimisation (RFC 9156) each server is asked only for the part it is responsible for.</p>
            <p>modDNS applies this on every resolver location and for every profile. It is always on and there is no setting that disables it.</p>
        </div>
    );

    const ednsClientSubnet = (
        <div className="space-y-2">
            <p>No. EDNS Client Subnet (ECS, RFC 7871) is a mechanism by which a resolver attaches part of your IP address to the queries it sends to authoritative DNS servers, mainly so that content delivery networks can pick a server near you. It also reveals your approximate network location to every authoritative server involved in a lookup.</p>
            <p>modDNS does not use ECS. Your address is never attached to upstream queries, and if your device adds an ECS option to its own queries it is discarded before the lookup leaves our resolver. Authoritative servers only see the address of the modDNS server location that handled your query. There is no setting to turn ECS on.</p>
        </div>
    );

    const whatIsDNSSEC = (
        <div className="space-y-2">
            <p>DNSSEC stands for Domain Name System Security Extensions. It's a security protocol that adds digital signatures to DNS records to ensure their authenticity and integrity. This helps prevent DNS spoofing attacks, where malicious actors could redirect users to fake websites.</p>
            <p>DNSSEC works by verifying that the DNS records have not been altered during transmission and that they come from a legitimate source. It's particularly important for securing domain names and ensuring that users reach the correct websites when they type URLs into their browsers.</p>
        </div>
    );

    const whatIsDNSSECDOBit = (
        <div className="space-y-2">
            <p>The DNSSEC OK (DO) bit, also known as the DNSSEC OK flag, is a flag in the DNS header that indicates whether the DNS client supports DNSSEC validation. When this bit is set to 1, it signals to the DNS resolver that the client wants the resolver to perform DNSSEC validation on the responses it provides.</p>
            <p>This allows the client to request signed DNS records and verify their authenticity. The DO bit was introduced to enable DNSSEC support in a backward-compatible manner, ensuring that clients and resolvers that do not support DNSSEC can still communicate with those that do.</p>
            <p>In modDNS, the DO bit is disabled by default to ensure compatibility with devices using systemd-resolved. DNSSEC validation is still performed automatically, even when the DO bit is not set.</p>
        </div>
    );

    const howToEnable2FA = (
        <ol className="list-decimal pl-5 space-y-1">
            <li>Go to Account Settings</li>
            <li>Enable TOTP (Time-based One-Time Password)</li>
            <li>Scan the QR code with an authenticator app</li>
            <li>Enter the verification code to confirm</li>
            <li>Save your backup codes securely</li>
        </ol>
    );

    const sessionManagement = (
        <div className="space-y-2">
            <p>Logging into the account via the website creates a session. You can log out using any of these methods:</p>
            <ul className="list-disc pl-5 space-y-1">
                <li><strong>Navigation logout:</strong> Click the 'Log out' button in the left sidebar navigation menu</li>
                <li><strong>Header logout:</strong> When on the Account preferences page, click the 'Logout' button in the top header</li>
                <li><strong>Log out other sessions:</strong> In Account preferences, use 'Log out other web sessions' to log out all sessions except your current one - keeping you logged in while securing other devices</li>
            </ul>
            <p>The first two options will end your current session and redirect you to the login page. The third option keeps your current session active while logging out all other devices for enhanced security.</p>
        </div>
    );

    const howToDeleteAccount = (
        <ol className="list-decimal pl-5 space-y-1">
            <li>Click the account email address at the bottom of the page</li>
            <li>Click 'Account preferences'</li>
            <li>Click the 'Delete Account' button at the bottom of the page</li>
            <li>A confirmation window will appear. Entering an 8-symbol code is required for confirmation</li>
            <li>After entering the code, click the 'Delete Account' button. A 'Cancel' button is also available on this confirmation window</li>
        </ol>
    );

    const whatAreDNSStamps = (
        <div className="space-y-2">
            <p>A DNS Stamp is a single string starting with <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">sdns://</code> that bundles everything a client needs to reach a resolver - its IP address, port, protocol (DoH, DoT, DoQ), hostname for TLS, URL path, and properties such as DNSSEC support. Instead of typing each field separately, you paste one string and the client unpacks the rest.</p>
            <p>Stamps were originally introduced by the DNSCrypt project, but today most encrypted-DNS clients understand them regardless of the underlying protocol. For the full format definition, see <a href="https://dnscrypt.info/stamps-specifications/" target="_blank" rel="noopener noreferrer" className={LINK_CLASS}><code className="px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">dnscrypt.info/stamps-specifications</code></a>.</p>
        </div>
    );

    const whereToFindDNSStamps = (
        <ol className="list-decimal pl-5 space-y-1">
            <li>Open the modDNS dashboard and select the profile you want a stamp for</li>
            <li>Go to <strong>Setup</strong> and choose <strong>Routers</strong></li>
            <li>Switch to the <strong>DNS Stamps</strong> tab</li>
            <li>Copy any of the three generated stamps: <strong>DNS over HTTPS</strong>, <strong>DNS over TLS</strong>, or <strong>DNS over QUIC</strong></li>
        </ol>
    );

    const dnsStampsCompatibleClients = (
        <div className="space-y-2">
            <p>Almost all stamp-aware clients accept the <strong>DoH stamp</strong>. The DoT and DoQ stamps are part of the <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">sdns://</code> specification but are far less widely adopted - at the time of writing, only AdGuard's ecosystem parses them.</p>
            <ul className="list-disc pl-5 space-y-1">
                <li><strong>DoH stamp</strong> - works with <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">dnscrypt-proxy</code>, AdGuard Home, AdGuard <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">dnsproxy</code>, UniFi Network DNS Shield, Intra (Android), and Pi-hole via an embedded dnscrypt-proxy</li>
                <li><strong>DoT stamp</strong> - AdGuard Home and AdGuard <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">dnsproxy</code> only. Everything else (Stubby, Unbound, systemd-resolved, MikroTik) configures DoT by hostname + port directly, not via a stamp.</li>
                <li><strong>DoQ stamp</strong> - same as DoT: AdGuard Home and AdGuard <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">dnsproxy</code> only.</li>
            </ul>
            <p>A common point of confusion: <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">dnscrypt-proxy</code> accepts only DoH, DNSCrypt, and ODoH stamps - feeding it a DoT or DoQ stamp returns an "Unsupported protocol" error.</p>
            <p>If your device only exposes hostname, port, and path fields separately, you don't need a stamp - follow the platform-specific guide under <strong>Setup</strong> instead.</p>
        </div>
    );

    const dnsStampsEncryption = (
        <div className="space-y-2">
            <p>No. A DNS Stamp is an <em>encoding format</em>, not an encryption layer. The encryption is already provided by the protocol the stamp points to:</p>
            <ul className="list-disc pl-5 space-y-1">
                <li><strong>DoH</strong> stamps → connection uses TLS over HTTPS</li>
                <li><strong>DoT</strong> stamps → connection uses TLS directly</li>
                <li><strong>DoQ</strong> stamps → connection uses QUIC, which negotiates TLS 1.3 in its handshake</li>
            </ul>
            <p>All three protocols encrypt every DNS query end-to-end between your client and modDNS. Using a stamp gives you the same encrypted transport you'd get by typing the resolver details by hand - it's just easier to copy and paste.</p>
        </div>
    );

    const whyNoDNSCryptStamp = (
        <div className="space-y-2">
            <p>The DNSCrypt protocol is a separate encrypted-DNS wire format that predates DoH/DoT/DoQ. modDNS doesn't currently run a DNSCrypt server, so issuing a DNSCrypt-protocol stamp would point clients at a service that doesn't exist.</p>
            <p>The DoH, DoT, and DoQ stamps we provide give you equivalent end-to-end encryption (all TLS-based). If you specifically use <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">dnscrypt-proxy</code>, configure it with the DoH stamp - that client supports DoH but not DoT/DoQ stamps. For DoT/DoQ stamps, AdGuard Home and AdGuard <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">dnsproxy</code> are the most common consumers.</p>
        </div>
    );

    const perDeviceDNSStamps = (
        <div className="space-y-2">
            <p>Yes. In the DNS Stamps tab, expand <strong>Advanced options</strong> and enter a label in the <strong>Device label</strong> field (for example <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">Living Room</code>). The three stamps refresh automatically a moment after you stop typing.</p>
            <p>The label is embedded in the DoH URL path and in the DoT/DoQ TLS hostname, exactly as described in the Device Identification section above. Generate one stamp per device, paste it into that device's client, and your Query Logs will tag each entry with that label.</p>
            <p>The same character and length rules apply as for any device identifier - see <em>"What are the rules for device identifiers?"</em> in the Device Identification section.</p>
        </div>
    );

    const localResolversWithModDNS = (
        <div className="space-y-2">
            <p>Yes, both. Put the local resolver in front of modDNS and let it forward every query it does not answer itself.</p>
            <ul className="list-disc pl-5 space-y-1">
                <li><strong>AdGuard Home</strong> speaks DoH, DoT and DoQ natively. Add <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">https://{dnsDomain}/dns-query/&lt;profile id&gt;</code>, <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">tls://&lt;profile id&gt;.{dnsDomain}</code> or <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">quic://&lt;profile id&gt;.{dnsDomain}:853</code> as an upstream, or paste one of your DNS Stamps. Click <strong>Test upstreams</strong> to confirm.</li>
                <li><strong>Pi-hole</strong> forwards plain DNS only, so it needs <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">dnscrypt-proxy</code> next to it. Configure dnscrypt-proxy with your DoH stamp (the ready-made <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">dnscrypt-proxy.toml</code> snippet is on the DNS Stamps tab under <strong>Setup</strong>) and set Pi-hole's upstream to the address dnscrypt-proxy listens on, for example <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">127.0.0.1#5053</code> when <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">listen_addresses</code> in <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">dnscrypt-proxy.toml</code> is <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">127.0.0.1:5053</code>; the two must match. Pi-hole's guide covers the installation: <a href="https://docs.pi-hole.net/guides/dns/dnscrypt-proxy/" target="_blank" rel="noopener noreferrer" className={LINK_CLASS}><code className="px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">docs.pi-hole.net/guides/dns/dnscrypt-proxy</code></a>.</li>
            </ul>
            <p>Your profile id is shown on the <strong>Setup</strong> page. To see the resolver as a named device in your query logs, generate the stamp with a device label (see <em>"Can I generate a per-device DNS Stamp?"</em>).</p>
            <p>Filter in one place only: a domain blocked by AdGuard Home or Pi-hole never reaches modDNS and is missing from your modDNS logs and statistics, so turn off the local blocklists and manage blocking in your modDNS profile.</p>
        </div>
    );

    const adGuardHomeCannotResolveUpstream = (
        <div className="space-y-2">
            <p>AdGuard Home looks up the modDNS hostname through its own <strong>Bootstrap DNS servers</strong> setting, not through your system resolver. By default it asks Quad9. If your network only allows DNS to one resolver, that lookup never gets an answer and <strong>Test upstreams</strong> reports "couldn't communicate with upstream" with "resolving hostname" in the message, even though the modDNS server is reachable.</p>
            <p>The most common case is a VPN client with a firewall or kill switch, such as the IVPN app, which only allows DNS to IVPN's own resolver. Two fixes, either one is enough:</p>
            <ul className="list-disc pl-5 space-y-1">
                <li><strong>Use a DNS Stamp as the upstream.</strong> A stamp carries the modDNS address, so no bootstrap lookup is needed. It keeps working whether the VPN is on or off.</li>
                <li><strong>Set the bootstrap to the resolver your network allows.</strong> With the IVPN app that is the IVPN DNS server; the address depends on your AntiTracker setting, see <a href="https://www.ivpn.net/knowledgebase/troubleshooting/what-is-the-ip-address-of-your-dns-servers/" target="_blank" rel="noopener noreferrer" className={LINK_CLASS}><code className="px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">What is the IP address of your DNS servers?</code></a>. This only works while the VPN is connected.</li>
            </ul>
            <p>AdGuard Home caches the result of the bootstrap lookup. If a setup that worked stops working after you turn a VPN on, restart AdGuard Home after changing the bootstrap, or switch to a stamp.</p>
        </div>
    );

    const renderFAQContent = () => (
        <div className="space-y-6">
            <FAQSection title="Basics" globalToggleSignal={toggleSignal} globalToggleState={toggleState}>
                <FAQItem
                    question="What is modDNS?"
                    answer="modDNS is a privacy-focused DNS service that helps protect privacy and improve security by blocking ads, trackers, and malicious domains. It supports modern DNS protocols including DNS-over-HTTPS (DoH), DNS-over-TLS (DoT), and DNS-over-QUIC (DoQ)."
                />
                <FAQItem
                    question="How do I get modDNS? Do I need a subscription?"
                    answer={howToGetModDNS}
                />
                <FAQItem
                    question="What DNS protocols do you support?"
                    answer={supportedProtocols}
                />
            </FAQSection>

            <FAQSection title="Privacy" globalToggleSignal={toggleSignal} globalToggleState={toggleState}>
                <FAQItem
                    question="How does modDNS protect my privacy?"
                    answer="By blocking known tracking domains, advertising networks, and malicious websites, using curated and custom blocklists, fewer data points about your online activities can be collected by privacy-invasive companies and information brokers. It also supports DNSSEC for additional security and offers two optional ways to monitor what's being blocked: statistics (counts only) and query logs, both off by default."
                />
                <FAQItem
                    question="Do you log my DNS queries?"
                    answer={
                        <div>
                            <p>Not unless you choose to. Data collection is off by default for every profile. In Settings under Data collection you can turn on statistics, query logs, or both:</p>
                            <br />
                            • <strong>Statistics</strong> - query counts per device, kept for 30 days by default, or for 90 days or 1 year if you choose. No domains and no IP addresses are stored.
                            <br />
                            • <strong>Query logs</strong> - a record of each query (time, device, domain, result), kept for the retention period you choose, from 1 hour to 1 month. Client IP addresses are stored only if you turn that on.
                            <br /><br />
                            <p>Turning either off permanently deletes what it stored; the deletion completes within an hour. Review our <span onClick={() => navigate('/privacy')} className="underline text-[var(--tailwind-colors-rdns-600)] hover:text-[var(--tailwind-colors-rdns-700)] cursor-pointer">Privacy Policy</span> for more information.</p>
                        </div>
                    }
                />
                <FAQItem
                    question="What is the Statistics page?"
                    answer="The Statistics page shows how many DNS queries your profile handled, how many were blocked and why, which protocols and devices they came from, and how many were DNSSEC-validated. Statistics are counts only: no domains and no IP addresses are stored, and they are kept for 30 days by default; you can keep them for 90 days or 1 year in Settings under Data collection. From the menu on the Statistics page, or in Settings, you can also choose Delete statistics history to remove all counts and start again. The page also shows your most queried domains and clients if you have turned on query logs."
                />
                <FAQItem
                    question="Why do new statistics take a while to appear, and why is part of today missing after I turned statistics off and on?"
                    answer={
                        <div>
                            <p>Statistics never record individual queries: to protect your privacy, they count queries in 15-minute blocks, which also add up into hourly and daily totals, and save a block only when it is complete. New counts therefore appear at the next quarter hour.</p>
                            <br />
                            <p>When you delete statistics history, or turn statistics off and back on before the current block ends, everything stored is permanently deleted, including the block that was still being counted. So that none of the deleted counts can come back, modDNS leaves that whole block out, including queries made later in it. Depending on the view, the rest of the current 15 minutes (last 3 and 6 hours), the rest of the hour (last 24 hours and 7 days), or the rest of the day in UTC (last 30 days and longer) stays empty. Counting continues normally from the next block, and the Statistics page shows when the first counts will appear.</p>
                        </div>
                    }
                />
                <FAQItem
                    question="Should I use Statistics or Query logs?"
                    answer="Use Statistics when you want counts without a history: how busy and how blocked a profile is, per device, without recording which sites were visited. Use Query logs when you need to see individual queries, for example to find out why a site is blocked or broken. Query logs are kept only for the short retention period you pick, and you can turn them off again at any time."
                />
                <FAQItem
                    question="Does modDNS use QNAME minimisation?"
                    answer={qnameMinimisation}
                />
                <FAQItem
                    question="Does modDNS send my IP address to other DNS servers (EDNS Client Subnet)?"
                    answer={ednsClientSubnet}
                />
            </FAQSection>

            <FAQSection title="Account & Profiles" globalToggleSignal={toggleSignal} globalToggleState={toggleState}>
                <FAQItem
                    question="What are DNS profiles?"
                    answer="DNS profiles are custom configurations that determine which blocklists and settings apply to your setup. Each profile has a unique ID that you use to configure your devices."
                />
                <FAQItem
                    question="How do I create a DNS profile?"
                    answer={howToCreateProfile}
                />
                <FAQItem
                    question="How do I rename a DNS profile?"
                    answer={howToRenameProfile}
                />
                <FAQItem
                    question="How do I delete a DNS profile?"
                    answer={howToDeleteProfile}
                />
                <FAQItem
                    question="What are sessions and what happens if I choose to log out of them?"
                    answer={sessionManagement}
                />
                <FAQItem
                    question="How do I delete my account?"
                    answer={howToDeleteAccount}
                />
            </FAQSection>

            <FAQSection title="Account access & subscription states" globalToggleSignal={toggleSignal} globalToggleState={toggleState}>
                <FAQItem
                    question="What happens to modDNS when my IVPN subscription expires?"
                    answer={
                        <div>
                            modDNS access follows your IVPN subscription. When it lapses, your account moves through reduced-access states rather than being switched off immediately:
                            <br /><br />
                            • <strong>Limited Access</strong> - DNS keeps resolving with your current settings, but blocklists, custom rules and profile settings are locked, and data collection can't be turned on. Whatever data collection is already on keeps running until you turn it off. You can still view statistics, turn statistics or query logs off, clear query logs and delete statistics history.
                            <br />
                            • <strong>Inactive</strong> - DNS resolution stops for your profiles and only account export and deletion remain available.
                            <br /><br />
                            In every case you regain full access by adding time to your IVPN account and re-syncing.
                        </div>
                    }
                />
                <FAQItem
                    question="What is Limited Access mode?"
                    answer="Your modDNS account is in limited access mode when your IVPN subscription has lapsed. DNS continues to resolve with your existing settings, but you can't change blocklists, custom rules or profile settings, or turn data collection on. Data collection that is already on keeps running until you turn it off. You can still view statistics, turn statistics or query logs off, clear query logs and delete statistics history. To regain full access, add time to your IVPN account."
                />
                <FAQItem
                    question="Why is my account Inactive?"
                    answer="An account becomes inactive after roughly 14 days in limited access mode, or immediately if your IVPN plan no longer includes modDNS (for example, after a downgrade to the Standard plan). While inactive, DNS resolution is stopped for your profiles and most of the dashboard is unavailable. You can still turn data collection off and delete stored statistics and query logs in Account preferences. Your account is not deleted - it stays recoverable."
                />
                <FAQItem
                    question="How do I restore access to an inactive account?"
                    answer={
                        <div>
                            Add time to your IVPN account so it once again includes modDNS, then re-sync your subscription:
                            <ol className="list-decimal ml-5 mt-2 space-y-1">
                                <li>Go to <span onClick={() => navigate('/account-preferences')} className="underline text-[var(--tailwind-colors-rdns-600)] hover:text-[var(--tailwind-colors-rdns-700)] cursor-pointer">Account Preferences</span>.</li>
                                <li>Use the "Sync with IVPN" action to refresh your subscription status.</li>
                            </ol>
                            <br />
                            Once synced, your full settings and DNS resolution are restored.
                        </div>
                    }
                />
            </FAQSection>

            <FAQSection title="Device Identification" globalToggleSignal={toggleSignal} globalToggleState={toggleState}>
                <FAQItem
                    question="What is device identification and why would I use it?"
                    answer="Device identification allows you to distinguish between different devices using the same DNS profile. When enabled, you can see which specific device made each DNS query in your logs, making it easier to track and troubleshoot DNS issues across multiple devices."
                />
                <FAQItem
                    question="How do I configure device identification for DNS-over-HTTPS (DoH)?"
                    answer={
                        <div>
                            For DoH connections, add your device identifier to the URL path:
                            <br /><br />
                            <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">
                                https://{dnsDomain}/dns-query/PROFILE_ID/DEVICE_ID
                            </code>
                            <br /><br />
                            Example: <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">https://{dnsDomain}/dns-query/8kqr1tbfco/laptop</code>
                            <br /><br />
                            Replace PROFILE_ID with your actual profile ID and DEVICE_ID with a name for your device (e.g., "laptop", "phone", "router").
                        </div>
                    }
                />
                <FAQItem
                    question="How do I configure device identification for DNS-over-TLS (DoT) and DNS-over-QUIC (DoQ)?"
                    answer={
                        <div>
                            For DoT and DoQ connections, add your device identifier as a subdomain:
                            <br /><br />
                            <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">
                                DEVICE_ID-PROFILE_ID.{dnsDomain}
                            </code>
                            <br /><br />
                            Examples:
                            <br />
                            • DoT (port 853): <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">laptop-8kqr1tbfco.{dnsDomain}</code>
                            <br />
                            • DoQ (UDP port 853): <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">phone-8kqr1tbfco.{dnsDomain}</code>
                            <br /><br />
                            Replace PROFILE_ID with your actual profile ID and DEVICE_ID with a name for your device. A single hyphen separates the device name from the profile ID. To put a space in the device name, write it as <code>--</code>: "Home Router" becomes <code className="bg-[var(--shadcn-ui-app-muted)] text-[var(--shadcn-ui-app-foreground)] px-2 py-0.5 rounded text-sm font-mono border border-[var(--shadcn-ui-app-border)]">home--router-8kqr1tbfco.{dnsDomain}</code>.
                        </div>
                    }
                />
                <FAQItem
                    question="What are the rules for device identifiers?"
                    answer={
                        <div>
                            Device identifiers follow a simple, privacy-focused convention. The system automatically normalizes and truncates values when needed.
                            <br /><br />
                            <strong>Length & Truncation</strong>
                            <br />
                            • Maximum length: <strong>16 characters</strong> (default). Anything longer is silently truncated.
                            <br />
                            • Shorter names (1-16 chars) are used as-is.
                            <br /><br />
                            <strong>Characters</strong>
                            <br />
                            • Letters (a-z, A-Z), digits (0-9), spaces and hyphens are accepted in input.
                            <br />
                            • Apostrophes and other punctuation are stripped during normalization (e.g. Bob's iPhone → stored as <code>bobs iphone</code>). You may still include them in the DoH URL (e.g. <code>Bob%27s%20iPhone</code>) but they won't appear in logs.
                            <br />
                            • For DoT/DoQ, spaces are represented as <code>--</code> in the hostname ("Home Router" → <code>home--router</code>).
                            <br />
                            • Characters outside a-z, A-Z, 0-9, space, hyphen are removed for DoT/DoQ hostnames.
                            <br /><br />
                            <strong>Normalization</strong>
                            <br />
                            • Input is lowercased for DNS label usage where required.
                            <br />
                            • Multiple spaces are preserved for DoH but condensed by removal of disallowed characters for DoT/DoQ after substitution.
                            <br />
                            • Example truncation: <code>this-is-my-fantastic-work-laptop</code> → <code>this-is-my-fanta</code>
                            <br /><br />
                            <strong>Examples</strong>
                            <br />
                            Good: <code>laptop</code>, <code>home router</code>, <code>ipad-pro</code>, <code>Bob%27s%20iPhone</code> (appears in logs as <code>bobs iphone</code>)
                            <br />
                            Truncated: <code>verylongdevicename123</code> → <code>verylongdevicena</code>
                            <br />
                            Removed chars (DoT/DoQ): <code>my*game+pc</code> → <code>mygamepc</code>
                        </div>
                    }
                />
                <FAQItem
                    question="Can I see device identifiers even if IP logging is disabled?"
                    answer="Device identifiers are shown in query logs even when the 'Log clients IP' setting is disabled in your profile. This allows you to identify devices without logging IP addresses for enhanced privacy."
                />
            </FAQSection>

            <FAQSection title="Blocklists" globalToggleSignal={toggleSignal} globalToggleState={toggleState}>
                <FAQItem
                    question="What blocklists are available in modDNS?"
                    answer="We support a wide range of popular blocklists, including Hagezi, OISD, AdGuard, StevenBlack and others. We curate blocklists combinations for different needs (eg. Basic, Comprehensive, Restrictive) so you can get started with recommended lists easily."
                />
                <FAQItem
                    question="How do I enable/disable blocklists?"
                    answer={blocklistsInstructions}
                />
                <FAQItem
                    question="What is service blocking (Services tab)?"
                    answer={servicesBlockingInfo}
                />
                <FAQItem
                    question="Can I block all DNS queries, instead of allowing all by default?"
                    answer={howToBlockAllQueries}
                />
                <FAQItem
                    question="How do I block subdomains in blocklists?"
                    answer="Subdomain blocking for blocklists is enabled by default. When enabled, if a blocklist contains a domain like example.com, all its subdomains (e.g. www.example.com) are also blocked. You can change this via 'Settings' > 'BLOCKLISTS' > 'Subdomains in blocklists'."
                />
                <FAQItem
                    question="Will blocklists break websites?"
                    answer="Some aggressive blocklists may occasionally block legitimate content. Start with 'Basic' protection and gradually add more comprehensive lists. You can always disable specific lists if you encounter issues."
                />
                <FAQItem
                    id={STALE_FAQ_ID}
                    question="Is a Stale blocklist still protecting me?"
                    answer={staleBlocklists}
                />
            </FAQSection>

            <FAQSection title="Custom Rules" globalToggleSignal={toggleSignal} globalToggleState={toggleState}>
                <FAQItem
                    question="How do I add a custom rule?"
                    answer={howToAddCustomRule}
                />
                <FAQItem
                    question="How are subdomains handled in custom rules?"
                    answer={customRulesSubdomainsInfo}
                />
                <FAQItem
                    question="What types of entries do Custom Rules support?"
                    answer={customRulesSupportedInputs}
                />
                <FAQItem
                    question="Is there a limit on how many custom rules I can add?"
                    answer="Yes. An account can hold up to 10,000 custom rules in total, counted across all of its profiles; denylist and allowlist entries both count, and there is no separate limit per profile. When your account gets close, the Custom Rules page shows how many rules are in use. New rules, and profile imports that would go over the limit, are refused until you remove some rules from any profile. A profile export always includes every rule."
                />
                <FAQItem
                    question="Which rules take precedence (allowlist, denylist, services, blocklists)?"
                    answer={rulePrecedenceInfo}
                />
                <FAQItem
                    question="I'm moving from Pi-hole, AdGuard, NextDNS or Control D. What works differently?"
                    answer={migratingRulesInfo}
                />
                <FAQItem
                    question="Do I need to add a wildcard symbol (*) for a custom rule?"
                    answer={wildcardRules}
                />
                <FAQItem
                    question="How does a leading or trailing dot (.) affect a domain?"
                    answer={dotRules}
                />
                <FAQItem
                    question="When a domain resolves to many IP addresses, do I need to add them all?"
                    answer={ipAddressRules}
                />
            </FAQSection>

            <FAQSection title="DNS Stamps" globalToggleSignal={toggleSignal} globalToggleState={toggleState}>
                <FAQItem
                    question="What are DNS Stamps?"
                    answer={whatAreDNSStamps}
                />
                <FAQItem
                    question="Where do I find my DNS Stamps?"
                    answer={whereToFindDNSStamps}
                />
                <FAQItem
                    question="Which clients can I use a DNS Stamp with?"
                    answer={dnsStampsCompatibleClients}
                />
                <FAQItem
                    question="Can I use AdGuard Home or Pi-hole with modDNS?"
                    answer={localResolversWithModDNS}
                />
                <FAQItem
                    question="Do DNS Stamps add an extra layer of encryption?"
                    answer={dnsStampsEncryption}
                />
                <FAQItem
                    question="Why don't you provide a DNSCrypt stamp?"
                    answer={whyNoDNSCryptStamp}
                />
                <FAQItem
                    question="Can I generate a per-device DNS Stamp?"
                    answer={perDeviceDNSStamps}
                />
            </FAQSection>

            <FAQSection title="Troubleshooting" globalToggleSignal={toggleSignal} globalToggleState={toggleState}>
                <FAQItem
                    question="How do I check if modDNS is working?"
                    answer={howToCheckIfModDNSIsWorking}
                />
                <FAQItem
                    question="Why are some websites not loading?"
                    answer={whyWebsitesAreNotWorking}
                />
                <FAQItem
                    question="AdGuard Home says it cannot resolve the modDNS upstream. Why?"
                    answer={adGuardHomeCannotResolveUpstream}
                />
                <FAQItem
                    question="Can I choose which modDNS server my queries are routed to?"
                    answer={canIChooseServer}
                />
            </FAQSection>

            <FAQSection title="Additional Settings" globalToggleSignal={toggleSignal} globalToggleState={toggleState}>
                <FAQItem
                    question="What is DNSSEC?"
                    answer={whatIsDNSSEC}
                />
                <FAQItem
                    question="What is the DNSSEC OK (DO) bit?"
                    answer={whatIsDNSSECDOBit}
                />
                <FAQItem
                    id="passkey-pin"
                    question="Why does my passkey ask for a PIN, fingerprint or face?"
                    answer={passkeyVerification}
                />
                <FAQItem
                    question="Do you support 2FA?"
                    answer={
                        <div>
                            Two-Factor Authentication adds an additional layer of security to your account. ModDNS supports 2FA, follow these steps:
                            <br />
                            {howToEnable2FA}
                        </div>
                    }
                />
            </FAQSection>
        </div>
    );

    return (
        <div className="relative min-h-screen w-full overflow-x-clip bg-[var(--public-page-background)]">
            <div className="relative z-10 py-8">
                <div className="w-full max-w-4xl mx-auto p-8">
                    {hasHistory && (
                        <div className="mb-6">
                            <Button
                                variant="ghost"
                                onClick={() => navigate(-1)}
                                className="flex items-center gap-2 px-3 py-1.5 h-auto min-h-0 text-[var(--tailwind-colors-rdns-600)] hover:text-[var(--tailwind-colors-rdns-700)] hover:bg-black/5 dark:hover:bg-white/10 rounded-md"
                            >
                                <ArrowLeft className="h-4 w-4" />
                                Back
                            </Button>
                        </div>
                    )}

                    <Card className="bg-[var(--shadcn-ui-app-popover)] border-[var(--shadcn-ui-app-border)]">
                        <CardContent className="p-8">
                            <div className="flex flex-col items-center mb-8">
                                <img
                                    className="mb-4 w-[200px] h-10 mx-auto"
                                    alt="modDNS logo"
                                    src={isDarkMode ? modDNSLogoDarkTheme : modDNSLogoLightTheme}
                                />
                                <h1 className="text-2xl font-bold text-[var(--shadcn-ui-app-foreground)] text-center font-mono">
                                    FAQ
                                </h1>
                            </div>

                            <div className="max-w-none text-[var(--shadcn-ui-app-foreground)]">
                                <div className="mb-6">
                                    <p className="text-sm text-[var(--shadcn-ui-app-muted-foreground)] mb-4">
                                        Last updated: {FAQ_LAST_UPDATED}
                                    </p>
                                    <div className="flex justify-end">
                                        <Button
                                            onClick={toggleAllFAQs}
                                            variant="outline"
                                            className="text-sm"
                                        >
                                            {toggleState ? 'Collapse All' : 'Expand All'}
                                        </Button>
                                    </div>
                                </div>

                                {renderFAQContent()}
                            </div>
                        </CardContent>
                    </Card>
                </div>
                <AuthFooter variant="relative" openInNewTab={false} />
            </div>
        </div>
    );
}
