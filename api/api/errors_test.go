package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strconv"
	"testing"

	"github.com/gofiber/fiber/v2"
	dbErrors "github.com/ivpn/dns/api/db/errors"
	"github.com/ivpn/dns/api/internal/webauthn"
	"github.com/ivpn/dns/api/model"
	"github.com/ivpn/dns/api/service"
	"github.com/ivpn/dns/api/service/account"
	"github.com/ivpn/dns/api/service/passkey"
	"github.com/ivpn/dns/api/service/profile"
	"github.com/ivpn/dns/api/service/subscription"
	"github.com/rs/zerolog"
	"github.com/stretchr/testify/assert"
	"go.mongodb.org/mongo-driver/mongo"
)

func TestHandleError(t *testing.T) {
	tests := []struct {
		name            string
		err             error
		errMsg          string
		details         []string
		expectedDetails []string
		expectedStatus  int
		expectedError   string
	}{
		{
			name:           "Syntax Error",
			err:            strconv.ErrSyntax,
			errMsg:         "test error",
			expectedStatus: 400,
			expectedError:  strconv.ErrSyntax.Error(),
		},
		{
			// specRef: api-endpoint-behaviour.md G26
			name:           "Invalid statistics retention",
			err:            profile.ErrStatisticsRetentionInvalid,
			errMsg:         "Failed to update profile",
			expectedStatus: 400,
			expectedError:  profile.ErrStatisticsRetentionInvalid.Error(),
		},
		{
			name:           "Not Found Resources",
			err:            dbErrors.ErrAccountNotFound,
			errMsg:         "Resource not found",
			expectedStatus: 404,
			expectedError:  ErrResourceNotFound.Error(),
		},
		{
			name:           "Duplicate Blocklist (generic 11000)",
			err:            mongo.WriteException{WriteErrors: []mongo.WriteError{{Code: 11000, Message: "E11000 duplicate key error collection: dns.blocklists index: blocklist_id dup key: { blocklist_id: \"ads\" }"}}},
			errMsg:         "Duplicate blocklist entry",
			expectedStatus: 400,
			expectedError:  ErrBlocklistAlreadyExists.Error(),
		},
		{
			name:           "Duplicate Email Index",
			err:            mongo.WriteException{WriteErrors: []mongo.WriteError{{Code: 11000, Message: "E11000 duplicate key error collection: dns.accounts index: email dup key: { email: \"user@example.com\" }"}}},
			errMsg:         "Failed to update account",
			expectedStatus: 400,
			expectedError:  "Unable to complete your request. Please try a different email address.",
		},
		{
			name:           "Generic Duplicate Key Other Index",
			err:            mongo.WriteException{WriteErrors: []mongo.WriteError{{Code: 11000, Message: "E11000 duplicate key error collection: dns.other index: something dup key: { something: \"x\" }"}}},
			errMsg:         "Failed to update other",
			expectedStatus: 400,
			expectedError:  "duplicate key error",
		},
		{
			name:           "Invalid Request Body",
			err:            ErrInvalidRequestBody,
			errMsg:         ErrInvalidRequestBody.Error(),
			expectedStatus: 400,
			expectedError:  ErrInvalidRequestBody.Error(),
		},
		{
			// specRef: api-endpoint-behaviour.md H2
			name:           "Blocklist already enabled",
			err:            profile.ErrBlocklistAlreadyEnabled,
			errMsg:         "Failed to enable blocklists",
			expectedStatus: 400,
			expectedError:  profile.ErrBlocklistAlreadyEnabled.Error(),
		},
		{
			// specRef: api-endpoint-behaviour.md H2
			name:           "Blocklist not found",
			err:            profile.ErrBlocklistNotFound,
			errMsg:         "Failed to enable blocklists",
			expectedStatus: 400,
			expectedError:  profile.ErrBlocklistNotFound.Error(),
		},
		{
			// specRef: account-export-import-behaviour.md V8
			name:           "Blocklist catalog unavailable",
			err:            profile.ErrBlocklistCatalogUnavailable,
			errMsg:         profile.ErrBlocklistCatalogUnavailable.Error(),
			expectedStatus: 503,
			expectedError:  profile.ErrBlocklistCatalogUnavailable.Error(),
		},
		{
			name:           "Unhandled Error",
			err:            errors.New("Unhandled error"),
			errMsg:         "An unexpected error occurred",
			expectedStatus: 500,
			expectedError:  "An unexpected error occurred",
		},
		{
			name:            "Single Detail",
			err:             errors.New("test error"),
			errMsg:          "An error occurred",
			details:         []string{"Detail1"},
			expectedDetails: []string{"Detail1"},
			expectedStatus:  500,
			expectedError:   "An error occurred",
		},
		{
			name:           "Empty Details",
			err:            errors.New("test error"),
			errMsg:         "Test error message",
			expectedStatus: 500,
			expectedError:  "Test error message",
		},
		{
			name:           "Email OTP Rate Limited",
			err:            account.ErrEmailOTPRateLimited,
			errMsg:         "failed to request email verification otp",
			expectedStatus: 429,
			expectedError:  account.ErrEmailOTPRateLimited.Error(),
		},
		{
			// specRef: api-endpoint-behaviour.md E12
			name:           "Too many failed 2FA attempts",
			err:            account.ErrTOTPTooManyAttempts,
			errMsg:         "failed to login",
			expectedStatus: 429,
			expectedError:  account.ErrTOTPTooManyAttempts.Error(),
		},
		{
			name:           "Same Email Address",
			err:            account.ErrSameEmailAddress,
			errMsg:         "failed to update email",
			expectedStatus: 400,
			expectedError:  account.ErrSameEmailAddress.Error(),
		},
		{
			// Unified reauth: bad password is mapped to 400. The session is
			// still valid; the failure is a piece of the request body. (We
			// deliberately avoid 401 here because the global axios interceptor
			// treats any 401 as session expiry and triggers a global logout.)
			name:           "Invalid Current Password",
			err:            account.ErrInvalidCurrentPassword,
			errMsg:         "failed to update email",
			expectedStatus: 400,
			expectedError:  account.ErrInvalidCurrentPassword.Error(),
		},
		{
			name:           "Invalid New Email",
			err:            account.ErrInvalidNewEmail,
			errMsg:         "failed to update email",
			expectedStatus: 400,
			expectedError:  account.ErrInvalidNewEmail.Error(),
		},
		{
			name:           "Missing Email Update Fields",
			err:            account.ErrMissingEmailUpdateFields,
			errMsg:         "failed to update email",
			expectedStatus: 400,
			expectedError:  account.ErrMissingEmailUpdateFields.Error(),
		},
		{
			name:           "Profile: Unsupported Schema Version",
			err:            profile.ErrUnsupportedSchemaVersion,
			errMsg:         "import failed",
			expectedStatus: 400,
			expectedError:  profile.ErrUnsupportedSchemaVersion.Error(),
		},
		{
			name:           "Profile: Invalid Export Kind",
			err:            profile.ErrInvalidExportKind,
			errMsg:         "import failed",
			expectedStatus: 400,
			expectedError:  profile.ErrInvalidExportKind.Error(),
		},
		{
			name:           "Profile: Empty Import Payload",
			err:            profile.ErrEmptyImportPayload,
			errMsg:         "import failed",
			expectedStatus: 400,
			expectedError:  profile.ErrEmptyImportPayload.Error(),
		},
		{
			name:           "Profile: Max Profiles Exceeded (direct sentinel)",
			err:            profile.ErrMaxProfilesExceeded,
			errMsg:         "import failed",
			expectedStatus: 400,
			expectedError:  profile.ErrMaxProfilesExceeded.Error(),
		},
		{
			name:           "Profile: Max Profiles Exceeded (wrapped with %w augmentation)",
			err:            fmt.Errorf("%w: would exceed limit of 100; have 98, payload has 5", profile.ErrMaxProfilesExceeded),
			errMsg:         "import failed",
			expectedStatus: 400,
			expectedError:  profile.ErrMaxProfilesExceeded.Error() + ": would exceed limit of 100; have 98, payload has 5",
		},
		{
			name:           "Profile: Max Custom Rules Reached",
			err:            profile.ErrMaxCustomRulesReached,
			errMsg:         "create custom rules failed",
			expectedStatus: 400,
			expectedError:  profile.ErrMaxCustomRulesReached.Error(),
		},
		{
			name:           "Profile: Too Many Profile IDs",
			err:            profile.ErrTooManyProfileIds,
			errMsg:         "export failed",
			expectedStatus: 400,
			expectedError:  profile.ErrTooManyProfileIds.Error(),
		},
		{
			name:           "Profile: Unsupported Import Mode",
			err:            profile.ErrUnsupportedImportMode,
			errMsg:         "import failed",
			expectedStatus: 400,
			expectedError:  profile.ErrUnsupportedImportMode.Error(),
		},
		{
			// specRef: api-endpoint-behaviour.md F12
			name:           "Passkey refusal answers with the passkey error only",
			err:            fmt.Errorf("%w: %w", passkey.ErrFinishLogin, fmt.Errorf("failed to finish login: %w", webauthn.ErrVerificationFailed)),
			errMsg:         "Failed to finish login",
			expectedStatus: 400,
			expectedError:  passkey.ErrFinishLogin.Error(),
		},
		{
			name:           "Profile: Invalid Export Scope",
			err:            profile.ErrInvalidExportScope,
			errMsg:         "export failed",
			expectedStatus: 400,
			expectedError:  profile.ErrInvalidExportScope.Error(),
		},
		{
			// specRef: api-endpoint-behaviour.md L12
			name:           "Wrapped sentinel answers with the sentinel's text",
			err:            fmt.Errorf("load catalog: %w", profile.ErrBlocklistCatalogUnavailable),
			errMsg:         "import failed",
			expectedStatus: 503,
			expectedError:  profile.ErrBlocklistCatalogUnavailable.Error(),
		},
		{
			// specRef: api-endpoint-behaviour.md L12
			name:           "Wrapped not-found sentinel",
			err:            fmt.Errorf("get profile: %w", dbErrors.ErrProfileNotFound),
			errMsg:         "Failed to get profile",
			expectedStatus: 404,
			expectedError:  ErrResourceNotFound.Error(),
		},
		{
			// specRef: api-endpoint-behaviour.md L12
			name:           "Wrapped invalid request body keeps the validation detail",
			err:            fmt.Errorf("decode: %w", ErrInvalidRequestBody),
			errMsg:         "customRules must be at most 1000",
			expectedStatus: 400,
			expectedError:  validationErrorPrefix + "customRules must be at most 1000",
		},
		{
			// specRef: api-endpoint-behaviour.md L12
			name:           "Wrapped service account error",
			err:            fmt.Errorf("register: %w", account.ErrAccountAlreadyExists),
			errMsg:         "failed to register account",
			expectedStatus: 400,
			expectedError:  account.ErrAccountAlreadyExists.Error(),
		},
		{
			// specRef: api-endpoint-behaviour.md L12
			name:            "Wrapped validation failure keeps its details",
			err:             fmt.Errorf("params: %w", ErrValidationFailed),
			errMsg:          ErrValidationFailed.Error(),
			details:         []string{"name required"},
			expectedDetails: []string{"name required"},
			expectedStatus:  400,
			expectedError:   ErrValidationFailed.Error(),
		},
		{
			// specRef: api-endpoint-behaviour.md L7, L12
			name:           "Wrapped TOTP error",
			err:            fmt.Errorf("login: %w", account.ErrInvalidTOTPCode),
			errMsg:         "failed to login",
			expectedStatus: 401,
			expectedError:  account.ErrInvalidTOTPCode.Error(),
		},
		{
			// specRef: api-endpoint-behaviour.md L9, L12
			name:           "Wrapped service account rate limit",
			err:            fmt.Errorf("reauth: %w", account.ErrReauthRateLimited),
			errMsg:         "failed to reauthenticate",
			expectedStatus: 429,
			expectedError:  account.ErrReauthRateLimited.Error(),
		},
		{
			// specRef: api-endpoint-behaviour.md L12
			name:           "Wrapped credential error",
			err:            fmt.Errorf("add passkey: %w", service.ErrSaveCredential),
			errMsg:         "failed to add passkey",
			expectedStatus: 400,
			expectedError:  service.ErrSaveCredential.Error(),
		},
		{
			// specRef: api-endpoint-behaviour.md L3, L12
			name:           "Wrapped duplicate email write",
			err:            fmt.Errorf("save account: %w", mongo.WriteException{WriteErrors: []mongo.WriteError{{Code: 11000, Message: "E11000 duplicate key error collection: dns.accounts index: email dup key: { email: \"user@example.com\" }"}}}),
			errMsg:         "Failed to update account",
			expectedStatus: 400,
			expectedError:  ErrEmailAlreadyExists.Error(),
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			app := fiber.New()
			app.Get("/test", func(c *fiber.Ctx) error {
				return HandleError(c, tt.err, tt.errMsg, tt.details...)
			})

			req := httptest.NewRequest(http.MethodGet, "/test", nil)
			resp, err := app.Test(req)

			assert.NoError(t, err)
			assert.Equal(t, tt.expectedStatus, resp.StatusCode)

			var errResp ErrResponse
			err = json.NewDecoder(resp.Body).Decode(&errResp)
			assert.NoError(t, err)
			assert.Equal(t, tt.expectedError, errResp.Error)
			if len(tt.details) > 0 {
				assert.Equal(t, tt.expectedDetails, errResp.Details)
			} else {
				assert.Empty(t, errResp.Details)
			}
		})
	}
}

// Every classified sentinel answers with its status, whether returned as is or wrapped.
// specRef: api-endpoint-behaviour.md L12
func TestHandleErrorSentinelStatuses(t *testing.T) {
	statuses := map[int][]error{
		400: {
			ErrValidationFailed, account.ErrAccountAlreadyExists, account.ErrAccountIdMissing,
			ErrInvalidRequestBody, model.ErrInvalidCustomRuleAction, account.ErrEmailAlreadyVerified,
			account.ErrPasswordTooSimple, account.ErrEmailNotVerified, account.ErrInvalidVerificationToken,
			account.ErrTokenExpired, account.ErrPasswordsDoNotMatch, profile.ErrProfileNameAlreadyExists,
			model.ErrInvalidRetention, profile.ErrProfileNameCannotBeEmpty, profile.ErrDefaultRuleInvalid,
			profile.ErrStatisticsRetentionInvalid, profile.ErrBlocklistNotFound, profile.ErrProfileNameEmpty,
			profile.ErrCustomRuleAlreadyExists, ErrInvalidCustomRuleSyntax, model.ErrInvalidCustomRuleSyntax,
			profile.ErrLastProfileInAccount, profile.ErrMaxProfilesLimitReached, profile.ErrInvalidServiceValue,
			profile.ErrServiceAlreadyEnabled, profile.ErrBlocklistAlreadyEnabled,
		},
		401: {ErrUnauthorized},
		404: {
			dbErrors.ErrAccountNotFound, dbErrors.ErrProfileNotFound, dbErrors.ErrCustomRuleNotFound,
			dbErrors.ErrSubscriptionNotFound,
		},
		409: {subscription.ErrSubscriptionScheduledForDeletion},
		429: {ErrSessionsLimitReached, profile.ErrQueryLogsRateLimited, profile.ErrStatisticsRateLimited},
		503: {profile.ErrBlocklistCatalogUnavailable},
	}

	for status, sentinels := range statuses {
		for _, sentinel := range sentinels {
			for _, err := range []error{sentinel, fmt.Errorf("context: %w", sentinel)} {
				app := fiber.New()
				app.Get("/test", func(c *fiber.Ctx) error {
					return HandleError(c, err, "request failed")
				})
				resp, testErr := app.Test(httptest.NewRequest(http.MethodGet, "/test", nil))
				assert.NoError(t, testErr)
				assert.Equal(t, status, resp.StatusCode, "error %q", err)
				assert.NoError(t, resp.Body.Close())
			}
		}
	}
}

// A refused passkey ceremony is logged below the Error level reported to Sentry,
// except a signature counter that did not increase, which may mean a cloned authenticator.
// Any other passkey error stays at Error.
// specRef: api-endpoint-behaviour.md F12, F13
func TestHandleErrorPasskeyRefusalLogLevel(t *testing.T) {
	tests := []struct {
		name      string
		err       error
		wantLevel string
	}{
		{"verification failed", fmt.Errorf("%w: %w", passkey.ErrFinishLogin, webauthn.ErrVerificationFailed), "warn"},
		{"ceremony not found", fmt.Errorf("%w: %w", passkey.ErrFinishRegistration, webauthn.ErrCeremonyNotFound), "warn"},
		{"clone detected", fmt.Errorf("%w: %w", passkey.ErrFinishReauth, webauthn.ErrCloneDetected), "error"},
		{"server failure reported as a passkey error", passkey.ErrBeginLogin, "error"},
		{"finish error that is not a refusal", fmt.Errorf("%w: %w", passkey.ErrFinishLogin, errors.New("store down")), "error"},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var buf bytes.Buffer
			logger := zerolog.New(&buf)
			app := fiber.New()
			app.Get("/test", func(c *fiber.Ctx) error {
				c.SetUserContext(logger.WithContext(c.UserContext()))
				return HandleError(c, tt.err, "Failed to finish")
			})

			resp, err := app.Test(httptest.NewRequest(http.MethodGet, "/test", nil))
			assert.NoError(t, err)
			assert.Equal(t, 400, resp.StatusCode)

			var entry map[string]any
			assert.NoError(t, json.Unmarshal(buf.Bytes(), &entry))
			assert.Equal(t, tt.wantLevel, entry["level"])
			assert.Equal(t, tt.err.Error(), entry["error"], "the cause is logged")
		})
	}
}
