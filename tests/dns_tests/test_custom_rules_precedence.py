import pytest
from dns.rdatatype import A

from libs.constants import (
    BLOCKLISTED_DOMAIN,
    BLOCKLISTED_SUBDOMAIN,
    RESOLVABLE_TEST_DOMAIN,
    RESOLVABLE_TEST_IP,
)
from libs.dns_lib import (
    answer_ip_is,
    assert_blocked,
    assert_not_blocked,
    is_blocked,
    is_resolved,
)
from libs.profile_helpers import SVC_GOOGLE_DOMAIN, SVC_GOOGLE_IP

# RFC 2606 reserved zone, in no blocklist. Its subdomains do not exist, so an
# allowed query answers NXDOMAIN; only the 0.0.0.0 sentinel means blocked.
SPEC_ZONE = "example.org"
# Blocked only by the barrier rule each specificity test adds last.
BARRIER_DOMAIN = "barrier.example.net"


class TestCustomRulesPrecedence:
    """
    Backend E2E tests verifying that custom rules take precedence
    over blocklist blocking and default_rule settings.

    The DNS proxy evaluates filtering tiers in priority order:
        CustomRules (tier 200) > Blocklists (tier 100) > DefaultRule (tier 0)

    Each test creates an isolated profile to avoid cross-test interference.
    """

    @pytest.mark.asyncio
    async def test_custom_allow_overrides_blocklist_block(
        self, user, ensure_test_blocklisted
    ):
        """Verify that a custom 'allow' rule overrides a blocklist 'block' for the same domain.

        Setup:
            - example.com is present in the blocklist (via ensure_test_blocklisted fixture).
            - A custom allow rule is created for example.com on a fresh profile.

        Expected:
            - The DNS query for example.com returns a valid IP (not 0.0.0.0)
              because CustomRules tier (200) takes precedence over Blocklists tier (100).
        """
        profile_id = user.new_profile("test_allow_overrides_blocklist")

        # Confirm the domain is blocked by the blocklist before adding the custom rule
        resp_blocked = await user.wait_for(
            profile_id, BLOCKLISTED_DOMAIN, A, is_blocked
        )
        assert_blocked(resp_blocked, BLOCKLISTED_DOMAIN)

        # Create custom allow rule for the blocklisted domain
        user.add_rule(profile_id, "allow", BLOCKLISTED_DOMAIN)

        # Query again -- custom allow should override blocklist block
        resp = await user.wait_for(profile_id, BLOCKLISTED_DOMAIN, A, is_resolved)
        assert_not_blocked(resp, BLOCKLISTED_DOMAIN)

    @pytest.mark.asyncio
    async def test_custom_allow_overrides_subdomain_blocklist_block(
        self, user, ensure_test_blocklisted
    ):
        """Verify that a custom 'allow' rule for a subdomain overrides inherited blocklist blocking.

        Setup:
            - example.com is in the blocklist; subdomain matching means sub.example.com
              is also blocked.
            - A custom allow rule is created for the exact subdomain sub.example.com.

        Expected:
            - The DNS query for sub.example.com returns a valid IP (not 0.0.0.0)
              because the exact custom allow rule overrides the inherited blocklist match.
        """
        profile_id = user.new_profile("test_allow_overrides_subdomain_blocklist")

        # Confirm subdomain is blocked by inherited blocklist rule
        resp_blocked = await user.wait_for(
            profile_id, BLOCKLISTED_SUBDOMAIN, A, is_blocked
        )
        assert_blocked(resp_blocked, BLOCKLISTED_SUBDOMAIN)

        # Create custom allow rule for the exact subdomain
        user.add_rule(profile_id, "allow", BLOCKLISTED_SUBDOMAIN)

        # Query again -- custom allow should override subdomain blocklist match.
        # Note: sub.example.com may not exist in DNS (NXDOMAIN / empty answer),
        # which is fine -- we only verify it's not actively blocked (0.0.0.0).
        # NOTE: negative assertion — cannot poll; may read pre-mutation state (see DNSLib.wait_until docstring)
        resp = await user.resolve(profile_id, BLOCKLISTED_SUBDOMAIN, A)
        if resp.answer:
            ip_addr = resp.answer[0].to_text().split(" ")[-1]
            assert ip_addr != "0.0.0.0", (
                f"Custom allow rule did not override subdomain blocklist block for "
                f"{BLOCKLISTED_SUBDOMAIN}; got {ip_addr}"
            )

    @pytest.mark.asyncio
    async def test_custom_wildcard_allow_overrides_blocklist(
        self, user, ensure_test_blocklisted
    ):
        """Verify that a wildcard custom 'allow' rule overrides blocklist blocking for subdomains.

        Setup:
            - example.com is in the blocklist (sub.example.com is blocked by inheritance).
            - A custom allow rule is created for *.example.com (wildcard).

        Expected:
            - The DNS query for sub.example.com returns a valid IP (not 0.0.0.0)
              because the wildcard custom allow rule matches and overrides the blocklist.
        """
        profile_id = user.new_profile("test_wildcard_allow_overrides_blocklist")

        # Confirm subdomain is blocked before adding wildcard allow
        resp_blocked = await user.wait_for(
            profile_id, BLOCKLISTED_SUBDOMAIN, A, is_blocked
        )
        assert_blocked(resp_blocked, BLOCKLISTED_SUBDOMAIN)

        # Create wildcard custom allow rule
        user.add_rule(profile_id, "allow", f"*.{BLOCKLISTED_DOMAIN}")

        # Query subdomain -- wildcard allow should override blocklist.
        # Note: sub.example.com may not exist in DNS (NXDOMAIN / empty answer),
        # which is fine -- we only verify it's not actively blocked (0.0.0.0).
        # NOTE: negative assertion — cannot poll; may read pre-mutation state (see DNSLib.wait_until docstring)
        resp = await user.resolve(profile_id, BLOCKLISTED_SUBDOMAIN, A)
        if resp.answer:
            ip_addr = resp.answer[0].to_text().split(" ")[-1]
            assert ip_addr != "0.0.0.0", (
                f"Wildcard custom allow rule did not override blocklist block for "
                f"{BLOCKLISTED_SUBDOMAIN}; got {ip_addr}"
            )

    @pytest.mark.asyncio
    async def test_custom_block_on_non_blocklisted_domain(self, user):
        """Verify that a custom 'block' rule blocks a domain that is not in any blocklist.

        Setup:
            - A new profile with default_rule = 'allow' (default behavior).
            - A custom block rule is created for facebook.com.

        Expected:
            - The DNS query for facebook.com returns 0.0.0.0 (blocked by custom rule),
              independent of any blocklist configuration.
        """
        profile_id = user.new_profile("test_custom_block_non_blocklisted")

        # Create custom block rule for a domain not in any blocklist
        user.add_rule(profile_id, "block", "facebook.com")

        resp = await user.wait_for(profile_id, "facebook.com", A, is_blocked)
        assert_blocked(resp, "facebook.com")

    @pytest.mark.asyncio
    async def test_default_block_rule_blocks_all(self, user):
        """Verify that setting default_rule to 'block' blocks all domains.

        Setup:
            - A new profile with default_rule set to 'block' via PATCH API.

        Expected:
            - Any DNS query (e.g., google.com) returns 0.0.0.0
              because the default rule blocks everything.
        """
        profile_id = user.new_profile("test_default_block_all")

        # Set default_rule to block
        user.patch_setting(profile_id, "/settings/privacy/default_rule", "block")

        resp = await user.wait_for(profile_id, "google.com", A, is_blocked)
        assert_blocked(resp, "google.com")

    @pytest.mark.asyncio
    async def test_custom_allow_overrides_default_block(self, user):
        """Verify that a custom 'allow' rule overrides a default_rule of 'block'.

        Setup:
            - A new profile with default_rule set to 'block'.
            - A custom allow rule is created for facebook.com.

        Expected:
            - The DNS query for facebook.com returns a valid IP (not 0.0.0.0)
              because the custom allow rule (tier 200) overrides the default block rule (tier 0).
        """
        profile_id = user.new_profile("test_allow_overrides_default_block")

        # Set default_rule to block
        user.patch_setting(profile_id, "/settings/privacy/default_rule", "block")

        # Confirm facebook.com is blocked by default rule
        resp_blocked = await user.wait_for(profile_id, "facebook.com", A, is_blocked)
        assert_blocked(resp_blocked, "facebook.com")

        # Create custom allow rule for facebook.com
        user.add_rule(profile_id, "allow", "facebook.com")

        # Query again -- custom allow should override default block
        resp = await user.wait_for(profile_id, "facebook.com", A, is_resolved)
        assert_not_blocked(resp, "facebook.com")

    @pytest.mark.asyncio
    async def test_blocklist_block_with_default_block(
        self, user, ensure_test_blocklisted
    ):
        """Verify blocking when both blocklist and default_rule agree on blocking.

        Setup:
            - example.com is in the blocklist (via ensure_test_blocklisted fixture).
            - A new profile with default_rule set to 'block'.

        Expected:
            - The DNS query for example.com returns 0.0.0.0 (both blocklist and default agree).
            - The DNS query for a non-blocklisted domain (e.g., google.com) also returns
              0.0.0.0 (blocked by default rule even though not in any blocklist).
        """
        profile_id = user.new_profile("test_blocklist_and_default_block")

        # Set default_rule to block
        user.patch_setting(profile_id, "/settings/privacy/default_rule", "block")

        # Blocklisted domain should be blocked (both blocklist and default rule)
        resp_blocklisted = await user.wait_for(
            profile_id, BLOCKLISTED_DOMAIN, A, is_blocked
        )
        assert_blocked(resp_blocklisted, BLOCKLISTED_DOMAIN)

        # Non-blocklisted domain should also be blocked (by default rule)
        resp_non_blocklisted = await user.wait_for(
            profile_id, "google.com", A, is_blocked
        )
        assert_blocked(resp_non_blocklisted, "google.com")

    # ------------------------------------------------------------------
    # Custom rule subdomain matching tests
    # ------------------------------------------------------------------

    @pytest.mark.asyncio
    async def test_exact_custom_block_does_not_block_www_subdomain(self, user):
        """Verify that an exact custom block rule does NOT block www.<domain>.

        When custom_rules_subdomains_rule is set to "exact", a rule for
        "facebook.com" (no wildcard) must only block the exact domain,
        not www.facebook.com.

        Wildcards (*.facebook.com or .facebook.com) are required to also
        cover subdomains when using exact mode.
        """
        profile_id = user.new_profile("test_exact_block_no_www")

        # Set custom_rules_subdomains_rule to "exact" so plain domains are not auto-expanded
        user.patch_setting(
            profile_id, "/settings/privacy/custom_rules_subdomains_rule", "exact"
        )

        # Create exact block rule for facebook.com
        user.add_rule(profile_id, "block", "facebook.com")

        # facebook.com itself should be blocked
        resp_exact = await user.wait_for(profile_id, "facebook.com", A, is_blocked)
        assert_blocked(resp_exact, "facebook.com")

        # www.facebook.com should NOT be blocked (exact match only)
        resp_www = await user.resolve(profile_id, "www.facebook.com", A)
        assert_not_blocked(resp_www, "www.facebook.com")

    @pytest.mark.asyncio
    async def test_wildcard_custom_block_blocks_www_subdomain(self, user):
        """Verify that a wildcard custom block rule *.facebook.com blocks www.facebook.com.

        Unlike exact rules, the "*.facebook.com" pattern matches the root domain
        AND all subdomains (www.facebook.com, ads.facebook.com, etc.).
        """
        profile_id = user.new_profile("test_wildcard_block_www")

        # Create wildcard block rule
        user.add_rule(profile_id, "block", "*.facebook.com")

        # facebook.com itself should be blocked
        resp_root = await user.wait_for(profile_id, "facebook.com", A, is_blocked)
        assert_blocked(resp_root, "facebook.com")

        # www.facebook.com should also be blocked
        resp_www = await user.resolve(profile_id, "www.facebook.com", A)
        assert_blocked(resp_www, "www.facebook.com")

    @pytest.mark.asyncio
    async def test_dot_prefix_custom_block_blocks_www_subdomain(self, user):
        """Verify that the dot-prefix syntax .facebook.com blocks www.facebook.com.

        The ".facebook.com" syntax is equivalent to "*.facebook.com" -- it blocks
        the root domain and all subdomains.
        """
        profile_id = user.new_profile("test_dot_prefix_block_www")

        # Create dot-prefix block rule
        user.add_rule(profile_id, "block", ".facebook.com")

        # facebook.com itself should be blocked
        resp_root = await user.wait_for(profile_id, "facebook.com", A, is_blocked)
        assert_blocked(resp_root, "facebook.com")

        # www.facebook.com should also be blocked
        resp_www = await user.resolve(profile_id, "www.facebook.com", A)
        assert_blocked(resp_www, "www.facebook.com")

    @pytest.mark.asyncio
    @pytest.mark.parametrize(
        "pattern,subdomain,expect_blocked",
        [
            ("facebook.com", "www.facebook.com", False),
            ("facebook.com", "ads.facebook.com", False),
            ("*.facebook.com", "www.facebook.com", True),
            ("*.facebook.com", "ads.facebook.com", True),
            (".facebook.com", "www.facebook.com", True),
            (".facebook.com", "m.facebook.com", True),
        ],
        ids=[
            "exact-no-www",
            "exact-no-ads",
            "wildcard-www",
            "wildcard-ads",
            "dot-www",
            "dot-mobile",
        ],
    )
    async def test_custom_block_subdomain_matching_matrix(
        self, user, pattern, subdomain, expect_blocked
    ):
        """Parametrized matrix: which custom rule patterns block which subdomains.

        Uses "exact" mode so that plain domains are stored as-is without
        auto-prepend.  This tests the proxy's pattern matching semantics:
        exact rules ("facebook.com") only block the exact domain, while
        wildcard ("*.facebook.com") and dot-prefix (".facebook.com") block
        the root domain and all subdomains.
        """
        profile_id = user.new_profile(f"test_matrix_{pattern}_{subdomain}")

        # Use "exact" mode so pattern matching is tested without auto-prepend
        user.patch_setting(
            profile_id, "/settings/privacy/custom_rules_subdomains_rule", "exact"
        )

        user.add_rule(profile_id, "block", pattern)

        if expect_blocked:
            resp = await user.wait_for(profile_id, subdomain, A, is_blocked)
        else:
            # NOTE: negative assertion — cannot poll; may read pre-mutation state (see DNSLib.wait_until docstring)
            resp = await user.resolve(profile_id, subdomain, A)

        if expect_blocked:
            assert_blocked(resp, subdomain)
        else:
            assert_not_blocked(resp, subdomain)

    # ------------------------------------------------------------------
    # custom_rules_subdomains_rule setting tests
    # ------------------------------------------------------------------

    @pytest.mark.asyncio
    async def test_include_mode_auto_prepends_wildcard(self, user):
        """Verify that "include" mode (default) auto-expands plain domains to block subdomains.

        When custom_rules_subdomains_rule is "include", adding "facebook.com" should
        store "*.facebook.com" and therefore block www.facebook.com.
        """
        profile_id = user.new_profile("test_include_mode_auto_prepend")

        # Default is "include" -- no need to explicitly set it
        user.add_rule(profile_id, "block", "facebook.com")

        # facebook.com itself should be blocked
        resp_root = await user.wait_for(profile_id, "facebook.com", A, is_blocked)
        assert_blocked(resp_root, "facebook.com")

        # www.facebook.com should also be blocked (auto-prepend made it *.facebook.com)
        resp_www = await user.resolve(profile_id, "www.facebook.com", A)
        assert_blocked(resp_www, "www.facebook.com")

    @pytest.mark.asyncio
    async def test_exact_mode_does_not_block_subdomain(self, user):
        """Verify that "exact" mode stores plain domains as-is without wildcard expansion.

        When custom_rules_subdomains_rule is "exact", adding "facebook.com" should
        only block the exact domain, not www.facebook.com.
        """
        profile_id = user.new_profile("test_exact_mode_no_subdomain")

        user.patch_setting(
            profile_id, "/settings/privacy/custom_rules_subdomains_rule", "exact"
        )

        user.add_rule(profile_id, "block", "facebook.com")

        # facebook.com itself should be blocked
        resp_root = await user.wait_for(profile_id, "facebook.com", A, is_blocked)
        assert_blocked(resp_root, "facebook.com")

        # www.facebook.com should NOT be blocked (exact match only)
        resp_www = await user.resolve(profile_id, "www.facebook.com", A)
        assert_not_blocked(resp_www, "www.facebook.com")

    @pytest.mark.asyncio
    async def test_custom_rules_subdomains_rule_setting_patch(self, user):
        """Verify that the custom_rules_subdomains_rule setting can be toggled via PATCH API.

        Steps:
          1. Create a profile (default "include")
          2. Verify the setting is "include" via GET
          3. PATCH to "exact"
          4. Verify the setting is "exact" via GET
          5. PATCH back to "include"
          6. Verify the setting is "include" via GET
        """
        profile_id = user.new_profile("test_setting_patch")

        # Step 1: Verify default is "include"
        profile = user.get_profile(profile_id)
        assert (
            profile.settings.privacy.custom_rules_subdomains_rule == "include"
        ), "Default custom_rules_subdomains_rule should be 'include'"

        # Step 2: PATCH to "exact"
        user.patch_setting(
            profile_id, "/settings/privacy/custom_rules_subdomains_rule", "exact"
        )
        profile = user.get_profile(profile_id)
        assert (
            profile.settings.privacy.custom_rules_subdomains_rule == "exact"
        ), "custom_rules_subdomains_rule should be 'exact' after PATCH"

        # Step 3: PATCH back to "include"
        user.patch_setting(
            profile_id, "/settings/privacy/custom_rules_subdomains_rule", "include"
        )
        profile = user.get_profile(profile_id)
        assert (
            profile.settings.privacy.custom_rules_subdomains_rule == "include"
        ), "custom_rules_subdomains_rule should be 'include' after toggling back"


async def _settle(user, profile_id):
    """Add a block rule for BARRIER_DOMAIN and poll until the proxy applies it.

    Redis replication is ordered and the proxy reads all of a profile's custom
    rules in one batch, so once the barrier is visible every earlier rule is too.
    That lets a test assert an "allowed" outcome with a single query.
    """
    user.add_rule(profile_id, "block", BARRIER_DOMAIN)
    resp = await user.wait_for(profile_id, BARRIER_DOMAIN, A, is_blocked)
    assert_blocked(resp, BARRIER_DOMAIN)


class TestCustomRuleSpecificity:
    """Section J of proxy-filtering-behaviour.md: when an Allowlist and a
    Denylist rule both match, the most specific rule wins and a tie goes to
    Allow. Rules are added through the API in Include mode unless a test says
    otherwise, so a typed ``ok.example.org`` is stored as ``*.ok.example.org``.
    """

    @pytest.mark.asyncio
    async def test_exception_allow_beats_parent_wildcard_block(self, user):
        """specRef: Z1 - deny-with-exception: block *.example.org, allow
        *.ok.example.org; ok.example.org is allowed (the allow names the domain).

        The exception is created before the broad block so neither creation
        order nor "first match wins" can produce the expected result.
        """
        pid = user.new_profile("z1_deny_with_exception")
        user.add_rule(pid, "allow", f"ok.{SPEC_ZONE}")
        user.add_rule(pid, "block", f"*.{SPEC_ZONE}")
        await _settle(user, pid)

        resp = await user.resolve(pid, f"ok.{SPEC_ZONE}", A)
        assert_not_blocked(resp, f"ok.{SPEC_ZONE}")

    @pytest.mark.asyncio
    async def test_longer_wildcard_suffix_wins(self, user):
        """specRef: Z2 - block *.example.org, allow *.ok.example.org;
        x.ok.example.org is allowed (longer suffix is the narrower wildcard)."""
        pid = user.new_profile("z2_longer_suffix")
        user.add_rule(pid, "block", f"*.{SPEC_ZONE}")
        user.add_rule(pid, "allow", f"*.ok.{SPEC_ZONE}")
        await _settle(user, pid)

        resp = await user.resolve(pid, f"x.ok.{SPEC_ZONE}", A)
        assert_not_blocked(resp, f"x.ok.{SPEC_ZONE}")

    @pytest.mark.asyncio
    async def test_exception_does_not_widen(self, user):
        """specRef: Z3 - block *.example.org, allow *.ok.example.org;
        other.example.org is still blocked (only the block matches)."""
        pid = user.new_profile("z3_exception_not_wider")
        user.add_rule(pid, "allow", f"ok.{SPEC_ZONE}")
        user.add_rule(pid, "block", f"*.{SPEC_ZONE}")
        await _settle(user, pid)

        resp = await user.wait_for(pid, f"other.{SPEC_ZONE}", A, is_blocked)
        assert_blocked(resp, f"other.{SPEC_ZONE}")

    @pytest.mark.asyncio
    async def test_exception_block_beats_parent_wildcard_allow(self, user):
        """specRef: Z4 - allow-with-exception: allow *.example.org, block
        *.ads.example.org; ads.example.org is blocked."""
        pid = user.new_profile("z4_allow_with_exception")
        user.add_rule(pid, "allow", f"*.{SPEC_ZONE}")
        user.add_rule(pid, "block", f"ads.{SPEC_ZONE}")
        await _settle(user, pid)

        resp = await user.wait_for(pid, f"ads.{SPEC_ZONE}", A, is_blocked)
        assert_blocked(resp, f"ads.{SPEC_ZONE}")

    @pytest.mark.asyncio
    async def test_equally_specific_rules_tie_goes_to_allow(self, user):
        """specRef: Z7 - a rank-3 tie goes to Allow: in Exact mode, block
        ok.example.org and allow *.ok.example.org both name ok.example.org.

        The literal Z6/Z7 rows (the same stored value in both lists) cannot be
        created through the API, which rejects a value already on the profile
        whatever its action, so this is the tie the API can produce.
        """
        pid = user.new_profile("z7_tie_allow")
        user.patch_setting(
            pid, "/settings/privacy/custom_rules_subdomains_rule", "exact"
        )
        user.add_rule(pid, "block", f"ok.{SPEC_ZONE}")
        user.add_rule(pid, "allow", f"*.ok.{SPEC_ZONE}")
        await _settle(user, pid)

        resp = await user.resolve(pid, f"ok.{SPEC_ZONE}", A)
        assert_not_blocked(resp, f"ok.{SPEC_ZONE}")

    @pytest.mark.asyncio
    async def test_nested_wildcard_block_beats_parent_allow(self, user):
        """specRef: Z9 - allow *.example.org, block *.cdn.example.org;
        img.cdn.example.org is blocked (16 > 12 literal characters)."""
        pid = user.new_profile("z9_nested_block")
        user.add_rule(pid, "block", f"*.cdn.{SPEC_ZONE}")
        user.add_rule(pid, "allow", f"*.{SPEC_ZONE}")
        await _settle(user, pid)

        resp = await user.wait_for(pid, f"img.cdn.{SPEC_ZONE}", A, is_blocked)
        assert_blocked(resp, f"img.cdn.{SPEC_ZONE}")

    @pytest.mark.asyncio
    async def test_nested_wildcard_allow_beats_parent_block(self, user):
        """specRef: Z10 - block *.example.org, allow *.cdn.example.org;
        img.cdn.example.org is allowed (16 > 12 literal characters)."""
        pid = user.new_profile("z10_nested_allow")
        user.add_rule(pid, "block", f"*.{SPEC_ZONE}")
        user.add_rule(pid, "allow", f"*.cdn.{SPEC_ZONE}")
        await _settle(user, pid)

        resp = await user.resolve(pid, f"img.cdn.{SPEC_ZONE}", A)
        assert_not_blocked(resp, f"img.cdn.{SPEC_ZONE}")

    @pytest.mark.asyncio
    async def test_keyword_block_beats_parent_wildcard_allow(self, user):
        """specRef: Z11 - allow *.example.org, block *ads*; ads.example.org is
        blocked (a keyword outranks a covering wildcard)."""
        pid = user.new_profile("z11_keyword_beats_wildcard")
        user.add_rule(pid, "allow", f"*.{SPEC_ZONE}")
        user.add_rule(pid, "block", "*ads*")
        await _settle(user, pid)

        resp = await user.wait_for(pid, f"ads.{SPEC_ZONE}", A, is_blocked)
        assert_blocked(resp, f"ads.{SPEC_ZONE}")

    @pytest.mark.asyncio
    async def test_named_domain_allow_beats_keyword_block(self, user):
        """specRef: Z12 - block *ads*, allow ads.example.org (stored
        *.ads.example.org in Include mode); ads.example.org is allowed because
        the allow names the domain."""
        pid = user.new_profile("z12_named_beats_keyword")
        user.add_rule(pid, "block", "*ads*")
        user.add_rule(pid, "allow", f"ads.{SPEC_ZONE}")
        await _settle(user, pid)

        resp = await user.resolve(pid, f"ads.{SPEC_ZONE}", A)
        assert_not_blocked(resp, f"ads.{SPEC_ZONE}")

    @pytest.mark.asyncio
    async def test_ip_allow_beats_asn_block(self, user):
        """specRef: Z16 - block AS15169, allow IP 8.8.8.8; an answer of
        8.8.8.8 is allowed (an IP rule outranks an ASN rule)."""
        pid = user.new_profile("z16_ip_beats_asn")
        user.add_rule(pid, "allow", SVC_GOOGLE_IP)
        user.add_rule(pid, "block", "AS15169")
        await _settle(user, pid)

        resp = await user.wait_for(
            pid, SVC_GOOGLE_DOMAIN, A, answer_ip_is(SVC_GOOGLE_IP)
        )
        assert_not_blocked(resp, SVC_GOOGLE_DOMAIN)
        assert answer_ip_is(SVC_GOOGLE_IP)(resp), (
            f"{SVC_GOOGLE_DOMAIN} should resolve to {SVC_GOOGLE_IP}"
        )

    @pytest.mark.asyncio
    async def test_ip_block_beats_asn_allow(self, user):
        """specRef: Z17 - allow AS15169, block IP 8.8.8.8; an answer of
        8.8.8.8 is blocked (an IP rule outranks an ASN rule)."""
        pid = user.new_profile("z17_ip_block_beats_asn")
        user.add_rule(pid, "allow", "AS15169")
        user.add_rule(pid, "block", SVC_GOOGLE_IP)
        await _settle(user, pid)

        resp = await user.wait_for(pid, SVC_GOOGLE_DOMAIN, A, is_blocked)
        assert_blocked(resp, SVC_GOOGLE_DOMAIN)

    @pytest.mark.asyncio
    async def test_domain_allow_beats_ip_block_across_phases(self, user):
        """specRef: Z22 - domain allow test.com (stored *.test.com), IP block
        of its answer; the name resolves because a domain-phase Allow overrides
        an IP-phase Block (specificity is never compared across phases)."""
        pid = user.new_profile("z22_cross_phase_allow")
        user.add_rule(pid, "allow", RESOLVABLE_TEST_DOMAIN)
        user.add_rule(pid, "block", RESOLVABLE_TEST_IP)
        await _settle(user, pid)

        resp = await user.wait_for(
            pid, RESOLVABLE_TEST_DOMAIN, A, answer_ip_is(RESOLVABLE_TEST_IP)
        )
        assert answer_ip_is(RESOLVABLE_TEST_IP)(resp), (
            f"{RESOLVABLE_TEST_DOMAIN} should resolve to {RESOLVABLE_TEST_IP}"
        )

    @pytest.mark.asyncio
    async def test_domain_block_is_final_over_ip_allow(self, user):
        """specRef: Z23 - domain block *.test.com, IP allow of its answer;
        test.com stays blocked because the IP phase never runs."""
        pid = user.new_profile("z23_domain_block_final")
        user.add_rule(pid, "allow", RESOLVABLE_TEST_IP)
        user.add_rule(pid, "block", f"*.{RESOLVABLE_TEST_DOMAIN}")
        await _settle(user, pid)

        resp = await user.wait_for(pid, RESOLVABLE_TEST_DOMAIN, A, is_blocked)
        assert_blocked(resp, RESOLVABLE_TEST_DOMAIN)
