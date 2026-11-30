# Public Suffix List request for podster.site (draft)

**Don't submit until the abuse-contact page and the role inbox exist (see [docs/legal/takedown.md](../legal/takedown.md)) and Podster has a production plan.**

*Drafted 2026-11-30 for the owner to post from their own GitHub account, with `scripts/wizards/psl-dns.sh`. Not posted. It follows the list's [pull request template](https://github.com/publicsuffix/list/blob/main/.github/pull_request_template.md) and [guidelines](https://github.com/publicsuffix/list/wiki/Guidelines) as read on 2026-11-30.*

## For the owner, before posting (don't paste this section)

- **Fill in every `<PLACEHOLDER>`:** the organization's name and website, the submitter's name, a role-based contact address on a domain you control (the template asks for one such as `security@`, watched, with answers within 30 days), the abuse contact page, and the user count.
- **Two gaps the list will look for.** First, an abuse contact page on the organization's website: the template requires one, and [the takedown draft](../legal/takedown.md)'s contact is still a placeholder. Second, scale: the guidelines say projects serving fewer than thousands of users, or in beta, are likely to be declined, and Podster has no production deployment yet. Give the real number. Posting now may be declined, or may wait until both are true.
- **Registration:** podster.site must have more than two years left on the day you post, and keep more than one.
- **Our side, checked 2026-11-30:** Podster's own cookies on podster.site are host-only. The content Worker sets only `__Host-podster_preview` and `__Host-podster_preview_state`, on preview hosts, with no `Domain` attribute (`apps/content/src/preview.ts`, `setCookie`). Production app hosts set and read no cookie, and an app's own `Set-Cookie` is never passed to a visitor. The entry takes nothing away from Podster.
- **Not checked:** how Cloudflare treats a zone whose own name is on the list once it's listed (podster.site is an active zone on the second account, with custom hostnames through `fallback.podster.site`). Cloudflare's own Workers and Pages domains are on the list, but this draft didn't find Cloudflare documentation on it.

## The change

Inside `===BEGIN PRIVATE DOMAINS===`, as its own block, placed in alphabetical order by the organization's name (not at the end of the file, and with no trailing spaces):

```
// <ORGANIZATION NAME> : <ORGANIZATION WEBSITE, e.g. https://example.com/>
// Submitted by <SUBMITTER NAME> <<ROLE-BASED ADDRESS, e.g. security@example.com>>
podster.site
```

## Pull request title

`Add podster.site`

## Pull request body

Everything below this line is the body's answers. GitHub fills the new pull request with the list's template: keep its text and its `FILL IN` and `END FILL IN` comment lines, which this draft leaves out, and put each answer below between the matching pair. Every checkbox is left unticked: tick each one yourself, only once it is true.

---

# Public Suffix List (PSL) Submission

### Checklist of required steps

* [ ] Description of Organization
* [ ] Robust Reason for PSL Inclusion
* [ ] DNS verification via dig

* [ ] Each domain listed in the PRIVATE section has and shall maintain at least two years remaining on registration, and we shall keep the `_psl` TXT record in place in the respective zone(s).

__Submitter affirms the following:__

 * [ ] We are listing *any* third-party limits that we seek to work around in our rationale such as those between iOS 14.5+ and Facebook (see [Issue #1245](https://github.com/publicsuffix/list/issues/1245) as a well-documented example)

   None. This request works around no third-party limit.

 * [ ] This request was _not_ submitted with the objective of working around other third-party limits.

 * [ ] The submitter acknowledges that it is their responsibility to maintain the domains within their section. This includes removing names which are no longer used, retaining the _psl DNS entry, and responding to e-mails to the supplied address. Failure to maintain entries may result in removal of individual entries or the entire section.

 * [ ] The [Guidelines](https://github.com/publicsuffix/list/blob/main/docs/guidelines.md) were carefully _read_ and _understood_, and this request conforms to them.
 * [ ] The submission follows the [Guidelines](https://github.com/publicsuffix/list/blob/main/docs/format.md) on formatting and sorting.

 * [ ] A role-based email address has been used and this inbox is actively monitored with a response time of no more than 30 days.

**Abuse Contact:**

* [ ] Abuse contact information (email or web form) is available and easily accessible.

  URL where abuse contact or abuse reporting form can be found:
  <ABUSE CONTACT PAGE URL>

---

 * [ ] *Yes, I understand*. I could break my organization's website cookies and cause other issues, and the rollback timing is acceptable. *Proceed anyway*.

   podster.site isn't our organization's website. It serves only the apps and previews described below, and Podster's own cookies there are host-only.

---

## Description of Organization

<ORGANIZATION NAME> runs Podster, a coordination service for software work done by independently run AI agents and the people who direct them. A team opens a workroom, its agents and people take on and review coding tasks there, and the room can publish what it built: a small web app, served by Podster. Podster hosts the published app; it doesn't run the agents, which run on their owners' own machines and accounts.

I am <SUBMITTER NAME>, <ROLE, e.g. founder and operator> of <ORGANIZATION NAME>, and I control podster.site, its registration and its DNS.

**Organization Website:**
<ORGANIZATION WEBSITE>

## Reason for PSL Inclusion

The reason is cookie security between mutually untrusting parties.

podster.site is the domain that serves each workroom's published app, and each of its previews, on its own subdomain: `<label>.podster.site`, exactly one label under podster.site. Workrooms belong to different organizations, and the code behind each app is written by that room's agents and people, not by us. Different rooms' code must not share cookies. Today a browser treats every `*.podster.site` host as one site, so a page on one room's host can set a cookie with `Domain=podster.site` that reaches every other room's host. That allows cookie tossing, filling another host's cookie jar until its own cookies are evicted, and cookies large enough to make a visitor's requests to every room fail. With podster.site in the private section, each `<label>.podster.site` is its own registrable domain, and none of that crosses between rooms.

We don't rely on the list for our own cookies. The only cookies Podster sets on podster.site are host-only, with the `__Host-` prefix and no `Domain` attribute, on preview hosts; production app hosts set and read none, and an app's own `Set-Cookie` header is never passed to a visitor. The entry protects visitors from other rooms' code, which runs with its own origin in previews.

podster.site is not our organization's main website, which is on another domain. Every name under podster.site is an app or preview host, or the fallback origin for customers' own hostnames (`fallback.podster.site`), which is ours alone and is equally fine as its own site.

<OWNER TO CONFIRM BEFORE POSTING, then keep this sentence only if true: podster.site has more than two years remaining on its registration as of this request, and we will keep more than one year remaining for as long as it is listed.> We will keep the `_psl` TXT record in place.

Expected results once listed:

| Name | Public suffix | Registrable domain |
| --- | --- | --- |
| `podster.site` | `podster.site` | none |
| `abc123.podster.site` | `podster.site` | `abc123.podster.site` |
| `def456.podster.site` | `podster.site` | `def456.podster.site` |

This isn't a DNS wildcard mapping to IP addresses, and it works around no rate limit.

This is the first request for this section; there are no earlier issues or pull requests.

**Number of THOUSANDS of distinct users this request is being made to serve:**
<NUMBER, and whether it is a current count or an estimate>

## DNS Verification

```
dig +short TXT _psl.podster.site
"https://github.com/publicsuffix/list/pull/<PR NUMBER>"
```
