package api

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"reflect"
	"strconv"
	"strings"

	"github.com/go-playground/validator/v10"
	"github.com/gofiber/fiber/v2"
	dbErrors "github.com/ivpn/dns/api/db/errors"
	"github.com/ivpn/dns/api/internal/reauth"
	intvldtr "github.com/ivpn/dns/api/internal/validator"
	"github.com/ivpn/dns/api/internal/webauthn"
	"github.com/ivpn/dns/api/model"
	"github.com/ivpn/dns/api/service"
	"github.com/ivpn/dns/api/service/account"
	"github.com/ivpn/dns/api/service/passkey"
	"github.com/ivpn/dns/api/service/profile"
	"github.com/ivpn/dns/api/service/subscription"
	"github.com/rs/zerolog"
	"github.com/rs/zerolog/log"
	"go.mongodb.org/mongo-driver/mongo"
)

var (
	ErrInvalidRequestBody            = errors.New("invalid request")
	ErrValidationFailed              = errors.New("validation failed")
	ErrFailedToRegisterAccount       = errors.New("failed to register account")
	ErrFailedToUpdateAccount         = errors.New("failed to update account")
	ErrFailedToDeleteAccount         = errors.New("failed to delete account")
	ErrFailedToDeleteSessions        = errors.New("failed to delete other sessions")
	ErrFailedToCreateCustomRule      = errors.New("failed to create custom rule")
	ErrFailedToUpdateCustomRule      = errors.New("failed to update custom rule")
	ErrFailedToDeleteCustomRule      = errors.New("failed to delete custom rule")
	ErrFailedToEnableBlocklists      = errors.New("failed to enable blocklists")
	ErrFailedToDisableBlocklists     = errors.New("failed to disable blocklists")
	ErrFailedToEnableServices        = errors.New("failed to enable services")
	ErrFailedToDisableServices       = errors.New("failed to disable services")
	ErrInvalidBlocklistValue         = errors.New("invalid blocklist value")
	ErrInvalidServiceValue           = errors.New("invalid service value")
	ErrResourceNotFound              = errors.New("resource not found")
	ErrFailedToCreateProfile         = errors.New("failed to create profile")
	ErrFailedToUpdateProfile         = errors.New("failed to update profile")
	ErrFailedToGetSubscription       = errors.New("failed to get subscription data")
	ErrFailedToUpdateSubscription    = errors.New("failed to update subscription")
	ErrFailedToGetQueryLogs          = errors.New("failed to get profile query logs")
	ErrFailedToGetQueryLogDevices    = errors.New("failed to get profile query log devices")
	ErrFailedToGetQueryLogTop        = errors.New("failed to get profile query log top domains")
	ErrFailedToGetQueryLogClients    = errors.New("failed to get profile query log clients")
	ErrFailedToGetQueryLogBlocklists = errors.New("failed to get profile query log blocklists")
	ErrFailedToGetStatistics         = errors.New("failed to get profile statistics")
	ErrFailedToDeleteStatistics      = errors.New("failed to delete profile statistics")
	ErrFailedToDeleteQueryLogs       = errors.New("failed to delete profile query logs")
	ErrFailedToGetAccount            = errors.New("failed to get account data")
	ErrFailedToVerifyEmail           = errors.New("failed to verify email")
	ErrEmailVerificationRequired     = errors.New("email address not verified")
	ErrFailedToAddBlocklist          = errors.New("failed to add blocklist")
	ErrBlocklistAlreadyExists        = errors.New("blocklist with this ID already exists")
	ErrEmailAlreadyExists            = errors.New("Unable to complete your request. Please try a different email address.")
	ErrTooManyDetails                = errors.New("too many details passed to HandleError function")
	ErrFailedToEnable2FA             = errors.New("failed to enable 2FA")
	ErrFailedToConfirm2FA            = errors.New("failed to confirm 2FA")
	ErrFailedToDisable2FA            = errors.New("failed to disable 2FA")
	ErrFailedToRegenerateBackupCodes = errors.New("failed to regenerate backup codes")
	ErrDisableTotpSuccess            = errors.New("2FA is disabled")
	// ErrTotpRequired                 = errors.New("TOTP is required")
	ErrInvalidTotpCode              = errors.New("invalid 2FA code")
	ErrInvalidCustomRuleSyntax      = errors.New("the rule needs to be a valid domain name, IPv4 or IPv6 address, or ASN")
	ErrFailedToGenerateMobileConfig = errors.New("failed to generate .mobileconfig")
	ErrFailedToGenerateDNSStamp     = errors.New("failed to generate DNS stamp")
	ErrGetSession                   = errors.New("could not get session")
	ErrSaveSession                  = errors.New("could not save session")
	ErrDeleteSession                = errors.New("could not delete session")
	ErrSessionsLimitReached         = errors.New("maximum number of active sessions reached")
	// WebAuthn specific errors
	ErrUnauthorized           = errors.New("unauthorized")
	ErrWebAuthnNotImplemented = errors.New("webauthn feature not fully implemented")
	ErrWebAuthnUnavailable    = errors.New("webauthn service unavailable")
)

type ErrResponse struct {
	Error   string   `json:"error"`
	Details []string `json:"details,omitempty"`
}

// validationErrorPrefix is prepended to every user-facing validation/bad-body
// message so the customer immediately understands the 400 is about their input
// (e.g. "Validation error: customRules must be at most 1000").
const validationErrorPrefix = "Validation error: "

// badRequestErrorText picks the response error text for a 400. For
// ErrInvalidRequestBody the caller passes the human-readable validation detail
// as errMsg (e.g. "customRules must be at most 1000"), which is preferred over
// the generic sentinel so the frontend can display something useful — prefixed
// with "Validation error: ". Other sentinel errors carry a server-side log
// message in errMsg, so they fall back to err.Error().
func badRequestErrorText(err error, errMsg string) string {
	if err == ErrInvalidRequestBody && errMsg != "" && errMsg != ErrInvalidRequestBody.Error() {
		return validationErrorPrefix + errMsg
	}
	return err.Error()
}

// HumanizeDecodeError turns a JSON-decode failure (from a strict
// DisallowUnknownFields decoder) into a user-facing message instead of leaking
// the raw encoding/json error text (e.g. `json: unknown field "_id"`).
func HumanizeDecodeError(err error) string {
	var typeErr *json.UnmarshalTypeError
	if errors.As(err, &typeErr) {
		field := typeErr.Field
		if i := strings.LastIndex(field, "."); i >= 0 {
			field = field[i+1:]
		}
		if field == "" {
			return fmt.Sprintf("A field has the wrong type (expected %s).", friendlyJSONType(typeErr.Type.String()))
		}
		return fmt.Sprintf("Field '%s' has the wrong type (expected %s).", field, friendlyJSONType(typeErr.Type.String()))
	}
	const unknownPrefix = "json: unknown field "
	if msg := err.Error(); strings.HasPrefix(msg, unknownPrefix) {
		field := strings.Trim(strings.TrimPrefix(msg, unknownPrefix), `"`)
		return fmt.Sprintf("Unknown field '%s' is not allowed.", field)
	}
	return "The file is not valid JSON."
}

// friendlyJSONType maps a Go type name to a user-facing description.
func friendlyJSONType(goType string) string {
	switch goType {
	case "bool":
		return "true or false"
	case "string":
		return "text"
	case "int", "int8", "int16", "int32", "int64",
		"uint", "uint8", "uint16", "uint32", "uint64",
		"float32", "float64":
		return "a number"
	default:
		return "a different type"
	}
}

func HandleError(c *fiber.Ctx, err error, errMsg string, details ...string) error {
	var passkeyErr *passkey.PasskeyError
	if errors.As(err, &passkeyErr) {
		return passkeyRefusal(c, err, passkeyErr, errMsg, details)
	}

	log.Ctx(c.UserContext()).Error().Err(err).Msg(errMsg)
	resp := new(ErrResponse)

	if len(details) > 0 {
		resp.Details = details
	}
	if msg, ok := unreadableRequest(err); ok {
		resp.Error = msg
		return c.Status(400).JSON(resp)
	}
	if errors.Is(err, account.ErrTOTPTooManyAttempts) {
		resp.Error = err.Error()
		return c.Status(429).JSON(resp)
	}

	// Unified reauth-credential failures map to 400. The reauth sentinels are
	// plain errors.New(...) values in no status table, so without this check
	// they would fall through to the default 500. ErrInvalidCurrentPassword is
	// aliased to reauth.ErrInvalidPassword, so this single check covers both names.
	//
	// Rationale for 400 (not 401): the caller's session is valid — what failed
	// is a piece of the request body (wrong password, wrong reauth_token, or a
	// missing/wrong 2FA code). Returning 401 would trigger the global axios
	// interceptor's session-expired logout flow, which is the wrong UX for a
	// typo'd password. 400 lets the dialog surface the error inline.
	if errors.Is(err, reauth.ErrMissingAuthMethod) ||
		errors.Is(err, reauth.ErrMultipleAuthMethods) ||
		errors.Is(err, reauth.ErrInvalidPassword) ||
		errors.Is(err, reauth.ErrInvalidReauthToken) ||
		errors.Is(err, reauth.ErrReauthTokenExpired) {
		resp.Error = err.Error()
		return c.Status(400).JSON(resp)
	}

	{
		var profileErr *profile.ProfileError
		if errors.As(err, &profileErr) {
			log.Ctx(c.UserContext()).Debug().Str("code", profileErr.Code).Msg(err.Error())
			resp.Error = err.Error()
			return c.Status(400).JSON(resp)
		}
	}

	var writeErr mongo.WriteException
	if errors.As(err, &writeErr) {
		for _, we := range writeErr.WriteErrors {
			if we.Code == 11000 {
				msg := we.Message
				switch {
				case strings.Contains(msg, "index: email"):
					// Duplicate account email
					resp.Error = ErrEmailAlreadyExists.Error()
				case strings.Contains(msg, "blocklist") || strings.Contains(msg, "blocklists"):
					// Duplicate blocklist id/name
					resp.Error = ErrBlocklistAlreadyExists.Error()
				default:
					// Generic duplicate key fallback
					resp.Error = "duplicate key error"
				}
				return c.Status(400).JSON(resp)
			}
		}
	}

	var totpErr *account.TOTPError
	if errors.As(err, &totpErr) {
		log.Printf("2FA Error: %s, Code: %s", totpErr.Message, totpErr.Code)
		resp.Error = totpErr.Error()
		return c.Status(401).JSON(resp)
	}
	var accountErr *account.ServiceAccountError
	if errors.As(err, &accountErr) {
		log.Printf("Service Account Error: %s, Code: %s", accountErr.Message, accountErr.Code)
		resp.Error = accountErr.Error()
		if errors.Is(err, account.ErrEmailOTPRateLimited) || errors.Is(err, account.ErrReauthRateLimited) {
			return c.Status(429).JSON(resp)
		}
		return c.Status(400).JSON(resp)
	}
	var credentialErr *service.CredentialError
	if errors.As(err, &credentialErr) {
		log.Printf("Credential Error: %s, Code: %s", credentialErr.Message, credentialErr.Code)
		resp.Error = credentialErr.Error()
		return c.Status(400).JSON(resp)
	}

	for _, m := range sentinelStatuses {
		for _, sentinel := range m.errs {
			if errors.Is(err, sentinel) {
				resp.Error = m.text(sentinel, errMsg)
				return c.Status(m.status).JSON(resp)
			}
		}
	}
	resp.Error = errMsg
	return c.Status(500).JSON(resp)
}

// sentinelStatus answers errs with status and the text built from the matched sentinel,
// never from the wrapping context, which stays in the log.
type sentinelStatus struct {
	errs   []error
	status int
	text   func(sentinel error, errMsg string) string
}

func sentinelText(sentinel error, _ string) string { return sentinel.Error() }

// sentinelStatuses is matched in order with errors.Is, so a wrapped sentinel answers
// like the sentinel itself. Typed errors (*account.ServiceAccountError and the others
// above) are answered before this table, so their sentinels do not belong in it.
var sentinelStatuses = []sentinelStatus{
	{
		errs: []error{
			ErrInvalidRequestBody, ErrValidationFailed, model.ErrInvalidCustomRuleAction,
			profile.ErrProfileNameAlreadyExists, model.ErrInvalidRetention, profile.ErrProfileNameCannotBeEmpty,
			profile.ErrDefaultRuleInvalid, profile.ErrStatisticsRetentionInvalid, profile.ErrBlocklistNotFound,
			profile.ErrProfileNameEmpty, profile.ErrCustomRuleAlreadyExists, ErrInvalidCustomRuleSyntax,
			model.ErrInvalidCustomRuleSyntax, profile.ErrLastProfileInAccount, profile.ErrMaxProfilesLimitReached,
			profile.ErrInvalidServiceValue, profile.ErrServiceAlreadyEnabled, profile.ErrBlocklistAlreadyEnabled,
		},
		status: 400,
		text:   badRequestErrorText,
	},
	{
		errs: []error{
			dbErrors.ErrAccountNotFound, dbErrors.ErrProfileNotFound, dbErrors.ErrCustomRuleNotFound,
			dbErrors.ErrSubscriptionNotFound,
		},
		status: 404,
		text:   func(error, string) string { return ErrResourceNotFound.Error() },
	},
	{errs: []error{ErrUnauthorized}, status: 401, text: sentinelText},
	{errs: []error{subscription.ErrSubscriptionScheduledForDeletion}, status: 409, text: sentinelText},
	{
		errs:   []error{ErrSessionsLimitReached, profile.ErrQueryLogsRateLimited, profile.ErrStatisticsRateLimited},
		status: 429,
		text:   sentinelText,
	},
	{errs: []error{profile.ErrBlocklistCatalogUnavailable}, status: 503, text: sentinelText},
}

// passkeyRefusal answers a passkey error with 400 and its own text; the cause in err's
// chain is only logged. A refused ceremony is the client's, so it is logged below the
// Error level reported to Sentry, except a signature counter that did not increase,
// which may mean a cloned authenticator (W3C WebAuthn L3 §6.1.1). Other passkey errors
// can carry a server failure and stay at Error.
func passkeyRefusal(c *fiber.Ctx, err error, passkeyErr *passkey.PasskeyError, errMsg string, details []string) error {
	level := zerolog.ErrorLevel
	if webauthn.IsRefusal(err) && !errors.Is(err, webauthn.ErrCloneDetected) {
		level = zerolog.WarnLevel
	}
	log.Ctx(c.UserContext()).WithLevel(level).Err(err).Str("code", passkeyErr.Code).Msg(errMsg)
	return c.Status(400).JSON(&ErrResponse{Error: passkeyErr.Error(), Details: details})
}

// validationFailed answers 400 "validation failed" with one "<field> <rule>" detail per rejected
// field of params, in field order. A non-validation error answers like ErrInvalidRequestBody.
func validationFailed(c *fiber.Ctx, params any, err error) error {
	var verrs validator.ValidationErrors
	if !errors.As(err, &verrs) {
		return HandleError(c, ErrInvalidRequestBody, err.Error())
	}
	details := make([]string, 0, len(verrs))
	for _, fe := range verrs {
		details = append(details, validationDetail(params, fe))
	}
	return HandleError(c, ErrValidationFailed, ErrValidationFailed.Error(), details...)
}

// validationDetail states the rule a field broke in the terms of the API: the accepted values,
// or the accepted integer range read from the field's validate tag.
func validationDetail(params any, fe validator.FieldError) string {
	field := fe.Field()
	if set, ok := intvldtr.TimespanTags[fe.Tag()]; ok {
		return field + " must be one of: " + set.String()
	}
	switch fe.Tag() {
	case "oneof":
		return field + " must be one of: " + strings.Join(strings.Fields(fe.Param()), ", ")
	case "required":
		return field + " is required"
	case "min", "max":
		if lo, hi, ok := intRange(params, fe.StructField()); ok {
			return field + " must be an integer between " + lo + " and " + hi
		}
		return field + " must be " + fe.Tag() + " " + fe.Param()
	}
	return field + " is invalid"
}

// intRange returns the min and max of a struct field's validate tag.
func intRange(params any, structField string) (lo, hi string, ok bool) {
	t := reflect.TypeOf(params)
	if t.Kind() == reflect.Pointer {
		t = t.Elem()
	}
	f, found := t.FieldByName(structField)
	if !found {
		return "", "", false
	}
	for _, rule := range strings.Split(f.Tag.Get("validate"), ",") {
		k, v, _ := strings.Cut(rule, "=")
		switch k {
		case "min":
			lo = v
		case "max":
			hi = v
		}
	}
	return lo, hi, lo != "" && hi != ""
}

// handleSessionTotpError answers a refused 2FA code on a signed-in request,
// including the code that goes with the password in a reauth. The session is
// valid, so a wrong or missing code is a bad request body: 401 would read as an
// expired session (same rule as the reauth errors above).
func handleSessionTotpError(c *fiber.Ctx, err error, msg string) error {
	var totpErr *account.TOTPError
	if errors.As(err, &totpErr) && !errors.Is(err, account.ErrTOTPTooManyAttempts) {
		log.Ctx(c.UserContext()).Warn().Err(err).Msg(msg)
		return c.Status(fiber.StatusBadRequest).JSON(ErrResponse{Error: err.Error()})
	}
	return HandleError(c, err, msg)
}

// unreadableRequest returns the 400 message for a request the handler could not
// read: a number that does not parse, or a body BodyParser could not decode (a
// missing or unsupported Content-Type, which fiber answers with 422, or JSON
// that is malformed or does not fit the request type).
func unreadableRequest(err error) (string, bool) {
	if errors.Is(err, strconv.ErrSyntax) {
		return err.Error(), true
	}
	var fiberErr *fiber.Error
	var syntaxErr *json.SyntaxError
	var typeErr *json.UnmarshalTypeError
	if (errors.As(err, &fiberErr) && fiberErr.Code == fiber.StatusUnprocessableEntity) ||
		errors.As(err, &syntaxErr) || errors.As(err, &typeErr) || errors.Is(err, io.ErrUnexpectedEOF) {
		return ErrInvalidRequestBody.Error(), true
	}
	return "", false
}
