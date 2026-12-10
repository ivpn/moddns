package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/gofiber/fiber/v2"
	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/suite"
	"go.mongodb.org/mongo-driver/bson/primitive"
	"golang.org/x/crypto/bcrypt"

	"github.com/ivpn/dns/api/api/requests"
	"github.com/ivpn/dns/api/config"
	dbErrors "github.com/ivpn/dns/api/db/errors"
	"github.com/ivpn/dns/api/internal/auth"
	"github.com/ivpn/dns/api/internal/validator"
	"github.com/ivpn/dns/api/internal/webauthn"
	"github.com/ivpn/dns/api/mocks"
	"github.com/ivpn/dns/api/model"
	"github.com/ivpn/dns/api/service"
	"github.com/ivpn/dns/api/service/passkey"
)

type WebAuthnAPITestSuite struct {
	suite.Suite
	validator *validator.APIValidator
	config    *config.Config
	mockDB    *mocks.Db
	mockCache *mocks.Cachecache
	mockServ  *mocks.Servicer
}

// storedCeremony is the JSON shape of WebAuthn ceremony state in the cache.
type storedCeremony struct {
	Type      webauthn.CeremonyType `json:"type"`
	AccountID string                `json:"account_id"`
	Purpose   string                `json:"purpose,omitempty"`
}

func decodeCeremony(state []byte) storedCeremony {
	var c storedCeremony
	if err := json.Unmarshal(state, &c); err != nil {
		return storedCeremony{Type: "invalid"}
	}
	return c
}

func TestWebAuthnAPITestSuite(t *testing.T) {
	suite.Run(t, new(WebAuthnAPITestSuite))
}

func (suite *WebAuthnAPITestSuite) SetupSuite() {
	var err error
	suite.validator, err = validator.NewAPIValidator()
	suite.Require().NoError(err)

	suite.config = &config.Config{
		API: &config.APIConfig{
			ApiAllowOrigin:        "http://localhost:3000",
			ApiAllowIP:            "*",
			SessionExpirationTime: 30 * time.Minute,
		},
		Service: &config.ServiceConfig{
			IdLimiterMax:        5,
			IdLimiterExpiration: time.Minute,
		},
		Server: &config.ServerConfig{
			Name: "modDNS Test",
			FQDN: "test.local",
		},
	}
}

func (suite *WebAuthnAPITestSuite) SetupTest() {
	suite.mockDB = mocks.NewDb(suite.T())
	suite.mockCache = mocks.NewCachecache(suite.T())
	suite.mockServ = mocks.NewServicer(suite.T())
}

func (suite *WebAuthnAPITestSuite) createServer() *APIServer {
	webAuthn, err := webauthn.New(webauthn.Config{
		RPID:          suite.config.Server.FQDN,
		RPDisplayName: suite.config.Server.Name,
		RPOrigins:     []string{suite.config.API.ApiAllowOrigin},
	}, suite.mockCache)
	suite.Require().NoError(err)

	srv := service.Service{
		Cfg:      *suite.config,
		Store:    suite.mockDB,
		Cache:    suite.mockCache,
		Webauthn: webAuthn,
	}
	srv.AccountServicer = suite.mockServ
	srv.SessionServicer = suite.mockServ

	return &APIServer{
		App:       fiber.New(),
		Service:   srv,
		Config:    suite.config,
		Validator: suite.validator,
	}
}

func readResponseBody(t *testing.T, resp *http.Response) []byte {
	t.Helper()
	defer resp.Body.Close()
	data, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("failed to read response body: %v", err)
	}
	return data
}

// specRef: F5
func (suite *WebAuthnAPITestSuite) TestBeginReauthSuccess() {
	for _, purpose := range []string{"email_change", "account_deletion", "profile_export", "profile_import", "password_set", "passkey_add", "passkey_delete", "backup_codes_regenerate", "totp_disable", "totp_enable", "sessions_delete"} {
		suite.Run(purpose, func() {
			suite.SetupTest()
			suite.beginReauthSucceeds(purpose)
		})
	}
}

func (suite *WebAuthnAPITestSuite) beginReauthSucceeds(purpose string) {
	server := suite.createServer()
	accountID := primitive.NewObjectID()

	acc := &model.Account{
		ID:    accountID,
		Email: "user@example.com",
	}

	credential := model.Credential{
		CredentialID: []byte{0x01, 0x02},
		PublicKey:    []byte{0xAA},
		Transport:    []string{"usb"},
		Flags: model.CredentialFlags{
			UserPresent:  true,
			UserVerified: true,
		},
		Authenticator: model.Authenticator{
			AAGUID:    []byte{0x01},
			SignCount: 1,
		},
	}

	suite.mockServ.On("GetAccount", mock.Anything, accountID.Hex()).Return(acc, nil).Once()
	suite.mockDB.On("GetCredentials", mock.Anything, accountID).Return([]model.Credential{credential}, nil).Once()
	suite.mockCache.On("SaveCeremony", mock.Anything, mock.AnythingOfType("string"), mock.MatchedBy(func(state []byte) bool {
		c := decodeCeremony(state)
		return c.Type == webauthn.CeremonyReauth && c.AccountID == accountID.Hex() && c.Purpose == purpose
	}), webauthn.CeremonyTimeout).Return(nil).Once()
	suite.mockCache.On("Incr", mock.Anything, mock.AnythingOfType("string"), mock.AnythingOfType("time.Duration")).Return(int64(1), nil).Once()
	suite.mockCache.On("Get", mock.Anything, mock.AnythingOfType("string")).Return("1", nil).Once()

	handler := server.beginReauth()
	app := fiber.New()
	app.Post("/", func(c *fiber.Ctx) error {
		c.Locals(auth.ACCOUNT_ID, accountID.Hex())
		return handler(c)
	})

	body, _ := json.Marshal(requests.WebAuthnReauthBeginRequest{Purpose: purpose})
	req := httptest.NewRequest("POST", "/", bytes.NewReader(body))
	req.Header.Set("Content-Type", "application/json")

	resp, err := app.Test(req)
	suite.Require().NoError(err)
	suite.Equal(200, resp.StatusCode)
	suite.Contains(resp.Header.Get("Set-Cookie"), WebAuthnTempCookie)

	respBody := readResponseBody(suite.T(), resp)
	var payload map[string]any
	suite.Require().NoError(json.Unmarshal(respBody, &payload))
	suite.Contains(payload, "publicKey")

	suite.mockServ.AssertExpectations(suite.T())
	suite.mockDB.AssertExpectations(suite.T())
	suite.mockCache.AssertExpectations(suite.T())
}

func (suite *WebAuthnAPITestSuite) TestBeginReauthValidationError() {
	server := suite.createServer()
	handler := server.beginReauth()
	app := fiber.New()
	app.Post("/", func(c *fiber.Ctx) error {
		c.Locals(auth.ACCOUNT_ID, primitive.NewObjectID().Hex())
		return handler(c)
	})

	req := httptest.NewRequest("POST", "/", bytes.NewReader([]byte(`{"purpose":"invalid"}`)))
	req.Header.Set("Content-Type", "application/json")

	resp, err := app.Test(req)
	suite.Require().NoError(err)
	suite.Equal(400, resp.StatusCode)

	respBody := readResponseBody(suite.T(), resp)
	payload := make(map[string]any)
	suite.Require().NoError(json.Unmarshal(respBody, &payload))
	suite.Equal("validation failed", payload["error"])
	details, ok := payload["details"].([]any)
	suite.Require().True(ok)
	suite.Contains(details, "oneof")
}

// Without a session the account-bound finish endpoints answer 401 before the ceremony is read.
// specRef: F4, F6
func (suite *WebAuthnAPITestSuite) TestAccountBoundFinishWithoutSessionIsUnauthorized() {
	for name, handler := range map[string]func(*APIServer) fiber.Handler{
		"reauth finish":      (*APIServer).finishReauth,
		"add-passkey finish": (*APIServer).finishAddPasskey,
	} {
		suite.Run(name, func() {
			suite.SetupTest()
			app := fiber.New()
			app.Post("/", handler(suite.createServer()))

			req := httptest.NewRequest("POST", "/", nil)
			req.AddCookie(&http.Cookie{Name: WebAuthnTempCookie, Value: "temp-token"})

			resp, err := app.Test(req)
			suite.Require().NoError(err)
			suite.Equal(401, resp.StatusCode)
			suite.mockCache.AssertNotCalled(suite.T(), "ConsumeCeremony", mock.Anything, mock.Anything)
		})
	}
}

func (suite *WebAuthnAPITestSuite) TestFinishReauthSessionError() {
	server := suite.createServer()
	accountID := primitive.NewObjectID().Hex()

	suite.mockCache.On("ConsumeCeremony", mock.Anything, "temp-token").Return(nil, errors.New("cache error")).Once()

	handler := server.finishReauth()
	app := fiber.New()
	app.Post("/", func(c *fiber.Ctx) error {
		c.Locals(auth.ACCOUNT_ID, accountID)
		return handler(c)
	})

	req := httptest.NewRequest("POST", "/", nil)
	req.AddCookie(&http.Cookie{Name: WebAuthnTempCookie, Value: "temp-token"})

	resp, err := app.Test(req)
	suite.Require().NoError(err)
	suite.Equal(500, resp.StatusCode)

	payload := make(map[string]any)
	suite.Require().NoError(json.Unmarshal(readResponseBody(suite.T(), resp), &payload))
	suite.Equal("Failed to finish reauth", payload["error"])

	suite.mockCache.AssertExpectations(suite.T())
}

// specRef: F10, W14a
func (suite *WebAuthnAPITestSuite) TestFinishRejectsStateFromAnotherCeremonyOrAccount() {
	accountID := primitive.NewObjectID().Hex()
	otherAccountID := primitive.NewObjectID().Hex()

	tests := []struct {
		name     string
		handler  func(*APIServer) fiber.Handler
		ceremony storedCeremony
	}{
		{"register finish with login state", (*APIServer).finishRegistration, storedCeremony{AccountID: otherAccountID, Type: webauthn.CeremonyLogin}},
		{"register finish with add-passkey state", (*APIServer).finishRegistration, storedCeremony{AccountID: otherAccountID, Type: webauthn.CeremonyAddPasskey}},
		{"register finish with untyped state", (*APIServer).finishRegistration, storedCeremony{AccountID: otherAccountID}},
		{"login finish with registration state", (*APIServer).finishLogin, storedCeremony{AccountID: otherAccountID, Type: webauthn.CeremonyRegistration}},
		{"login finish with reauth state", (*APIServer).finishLogin, storedCeremony{AccountID: otherAccountID, Type: webauthn.CeremonyReauth, Purpose: "email_change"}},
		{"add-passkey finish with login state", (*APIServer).finishAddPasskey, storedCeremony{AccountID: accountID, Type: webauthn.CeremonyLogin}},
		{"add-passkey finish with another account's state", (*APIServer).finishAddPasskey, storedCeremony{AccountID: otherAccountID, Type: webauthn.CeremonyAddPasskey}},
		{"reauth finish with login state", (*APIServer).finishReauth, storedCeremony{AccountID: accountID, Type: webauthn.CeremonyLogin}},
		{"reauth finish with another account's state", (*APIServer).finishReauth, storedCeremony{AccountID: otherAccountID, Type: webauthn.CeremonyReauth, Purpose: "email_change"}},
	}

	for _, tt := range tests {
		suite.Run(tt.name, func() {
			suite.SetupTest()
			server := suite.createServer()
			state, err := json.Marshal(tt.ceremony)
			suite.Require().NoError(err)
			suite.mockCache.On("ConsumeCeremony", mock.Anything, "temp-token").Return(state, nil).Once()

			handler := tt.handler(server)
			app := fiber.New()
			app.Post("/", func(c *fiber.Ctx) error {
				c.Locals(auth.ACCOUNT_ID, accountID)
				return handler(c)
			})

			req := httptest.NewRequest("POST", "/", bytes.NewReader([]byte(`{}`)))
			req.Header.Set("Content-Type", "application/json")
			req.AddCookie(&http.Cookie{Name: WebAuthnTempCookie, Value: "temp-token"})
			req.AddCookie(&http.Cookie{Name: PASessionCookie, Value: "pa-session-cookie-value"})

			resp, err := app.Test(req)
			suite.Require().NoError(err)
			suite.Equal(400, resp.StatusCode)
			suite.False(cookieCleared(resp, PASessionCookie), "a failed ceremony keeps pa_session")
			suite.mockCache.AssertExpectations(suite.T())
		})
	}
}

// A finish call whose ceremony state is gone (expired, used or never begun) is refused with 400.
// specRef: F11
func (suite *WebAuthnAPITestSuite) TestFinishWithUnknownCeremonyIsRefused() {
	accountID := primitive.NewObjectID().Hex()

	tests := []struct {
		name    string
		handler func(*APIServer) fiber.Handler
		wantErr *passkey.PasskeyError
	}{
		{"register finish", (*APIServer).finishRegistration, passkey.ErrFinishRegistration},
		{"login finish", (*APIServer).finishLogin, passkey.ErrFinishLogin},
		{"add-passkey finish", (*APIServer).finishAddPasskey, passkey.ErrFinishAddPasskey},
		{"reauth finish", (*APIServer).finishReauth, passkey.ErrFinishReauth},
	}

	for _, tt := range tests {
		suite.Run(tt.name, func() {
			suite.SetupTest()
			server := suite.createServer()
			suite.mockCache.On("ConsumeCeremony", mock.Anything, "temp-token").Return(nil, webauthn.ErrCeremonyNotFound).Once()

			handler := tt.handler(server)
			app := fiber.New()
			app.Post("/", func(c *fiber.Ctx) error {
				c.Locals(auth.ACCOUNT_ID, accountID)
				return handler(c)
			})

			req := httptest.NewRequest("POST", "/", bytes.NewReader([]byte(`{}`)))
			req.Header.Set("Content-Type", "application/json")
			req.AddCookie(&http.Cookie{Name: WebAuthnTempCookie, Value: "temp-token"})

			resp, err := app.Test(req)
			suite.Require().NoError(err)
			suite.Equal(400, resp.StatusCode)
			payload := make(map[string]any)
			suite.Require().NoError(json.Unmarshal(readResponseBody(suite.T(), resp), &payload))
			suite.Equal(tt.wantErr.Error(), payload["error"])
			suite.mockCache.AssertExpectations(suite.T())
		})
	}
}

// A finish call without the ceremony cookie is refused with 400 and the endpoint's
// passkey error, not 401: the caller's session, if any, is still valid.
// specRef: F11
func (suite *WebAuthnAPITestSuite) TestFinishWithoutCeremonyCookieIsRefused() {
	tests := []struct {
		name    string
		handler func(*APIServer) fiber.Handler
		wantErr *passkey.PasskeyError
	}{
		{"register finish", (*APIServer).finishRegistration, passkey.ErrFinishRegistration},
		{"login finish", (*APIServer).finishLogin, passkey.ErrFinishLogin},
		{"add-passkey finish", (*APIServer).finishAddPasskey, passkey.ErrFinishAddPasskey},
		{"reauth finish", (*APIServer).finishReauth, passkey.ErrFinishReauth},
	}

	for _, tt := range tests {
		suite.Run(tt.name, func() {
			suite.SetupTest()
			handler := tt.handler(suite.createServer())
			app := fiber.New()
			app.Post("/", func(c *fiber.Ctx) error {
				c.Locals(auth.ACCOUNT_ID, primitive.NewObjectID().Hex())
				return handler(c)
			})

			req := httptest.NewRequest("POST", "/", bytes.NewReader([]byte(`{}`)))
			req.Header.Set("Content-Type", "application/json")

			resp, err := app.Test(req)
			suite.Require().NoError(err)
			suite.Equal(400, resp.StatusCode)
			payload := make(map[string]any)
			suite.Require().NoError(json.Unmarshal(readResponseBody(suite.T(), resp), &payload))
			suite.Equal(tt.wantErr.Error(), payload["error"])
			suite.mockCache.AssertNotCalled(suite.T(), "ConsumeCeremony", mock.Anything, mock.Anything)
		})
	}
}

// specRef: F3
func (suite *WebAuthnAPITestSuite) TestBeginAddPasskeyRequiresVerification() {
	accountID := primitive.NewObjectID()
	hash, err := bcrypt.GenerateFromPassword([]byte("CurrentPass123!"), bcrypt.MinCost)
	suite.Require().NoError(err)
	password := string(hash)
	freshToken := func(tokenType string) model.Token {
		return model.Token{Type: tokenType, Value: "reauth-token", ExpiresAt: time.Now().Add(time.Minute)}
	}

	tests := []struct {
		name     string
		body     string
		account  model.Account
		verified bool
		mfaCheck bool
	}{
		{name: "no verification", body: `{}`, account: model.Account{Password: &password}},
		{name: "wrong password", body: `{"current_password":"wrong"}`, account: model.Account{Password: &password}, mfaCheck: true},
		{name: "token for another purpose", body: `{"reauth_token":"reauth-token"}`, account: model.Account{Tokens: []model.Token{freshToken(auth.TokenTypeReauthEmailChange)}}},
		{name: "current password", body: `{"current_password":"CurrentPass123!"}`, account: model.Account{Password: &password}, verified: true, mfaCheck: true},
		{name: "passkey_add reauth token", body: `{"reauth_token":"reauth-token"}`, account: model.Account{Tokens: []model.Token{freshToken(auth.TokenTypeReauthPasskeyAdd)}}, verified: true},
	}

	for _, tt := range tests {
		suite.Run(tt.name, func() {
			suite.SetupTest()
			server := suite.createServer()
			acc := tt.account
			acc.ID = accountID
			acc.Email = "user@example.com"

			suite.mockServ.On("GetAccount", mock.Anything, accountID.Hex()).Return(&acc, nil).Maybe()
			suite.mockDB.On("GetAccountById", mock.Anything, accountID.Hex()).Return(&acc, nil).Maybe()
			if tt.mfaCheck {
				suite.mockServ.On("MfaCheck", mock.Anything, mock.Anything, mock.Anything).Return(nil).Once()
			}
			if tt.verified {
				suite.mockDB.On("UpdateAccount", mock.Anything, mock.Anything).Return(&acc, nil).Maybe()
				suite.mockDB.On("GetCredentials", mock.Anything, accountID).Return([]model.Credential{}, nil).Once()
				suite.mockCache.On("SaveCeremony", mock.Anything, mock.AnythingOfType("string"), mock.MatchedBy(func(state []byte) bool {
					c := decodeCeremony(state)
					return c.Type == webauthn.CeremonyAddPasskey && c.AccountID == accountID.Hex()
				}), webauthn.CeremonyTimeout).Return(nil).Once()
			}

			handler := server.beginAddPasskey()
			app := fiber.New()
			app.Post("/", func(c *fiber.Ctx) error {
				c.Locals(auth.ACCOUNT_ID, accountID.Hex())
				return handler(c)
			})
			req := httptest.NewRequest("POST", "/", bytes.NewReader([]byte(tt.body)))
			req.Header.Set("Content-Type", "application/json")

			resp, err := app.Test(req)
			suite.Require().NoError(err)
			if tt.verified {
				suite.Equal(200, resp.StatusCode)
				suite.Empty(acc.Tokens, "the reauth token is single-use")
			} else {
				suite.Equal(400, resp.StatusCode)
				suite.mockCache.AssertNotCalled(suite.T(), "SaveCeremony", mock.Anything, mock.Anything, mock.Anything, mock.Anything)
			}
			suite.mockServ.AssertExpectations(suite.T())
			suite.mockDB.AssertExpectations(suite.T())
			suite.mockCache.AssertExpectations(suite.T())
		})
	}
}

// specRef: F8
func (suite *WebAuthnAPITestSuite) TestDeletePasskeyRequiresVerification() {
	accountID := primitive.NewObjectID()
	credentialID := primitive.NewObjectID()
	hash, err := bcrypt.GenerateFromPassword([]byte("CurrentPass123!"), bcrypt.MinCost)
	suite.Require().NoError(err)
	password := string(hash)
	freshToken := func(tokenType string) model.Token {
		return model.Token{Type: tokenType, Value: "reauth-token", ExpiresAt: time.Now().Add(time.Minute)}
	}

	tests := []struct {
		name     string
		body     string
		account  model.Account
		verified bool
		mfaCheck bool
	}{
		{name: "no verification", body: `{}`, account: model.Account{Password: &password}},
		{name: "wrong password", body: `{"current_password":"wrong"}`, account: model.Account{Password: &password}, mfaCheck: true},
		{name: "token for another purpose", body: `{"reauth_token":"reauth-token"}`, account: model.Account{Password: &password, Tokens: []model.Token{freshToken(auth.TokenTypeReauthPasskeyAdd)}}},
		{name: "current password", body: `{"current_password":"CurrentPass123!"}`, account: model.Account{Password: &password}, verified: true, mfaCheck: true},
		{name: "passkey_delete reauth token", body: `{"reauth_token":"reauth-token"}`, account: model.Account{Password: &password, Tokens: []model.Token{freshToken(auth.TokenTypeReauthPasskeyDelete)}}, verified: true},
	}

	for _, tt := range tests {
		suite.Run(tt.name, func() {
			suite.SetupTest()
			server := suite.createServer()
			acc := tt.account
			acc.ID = accountID

			suite.mockDB.On("GetCredentialByID", mock.Anything, credentialID).Return(&model.Credential{ID: credentialID, AccountID: accountID}, nil).Maybe()
			suite.mockDB.On("GetCredentialsCount", mock.Anything, accountID).Return(2, nil).Maybe()
			suite.mockDB.On("GetAccountById", mock.Anything, accountID.Hex()).Return(&acc, nil).Maybe()
			if tt.mfaCheck {
				suite.mockServ.On("MfaCheck", mock.Anything, mock.Anything, mock.Anything).Return(nil).Once()
			}
			if tt.verified {
				suite.mockDB.On("UpdateAccount", mock.Anything, mock.Anything).Return(&acc, nil).Maybe()
				suite.mockDB.On("DeleteCredentialByID", mock.Anything, credentialID, accountID).Return(nil).Once()
			}

			handler := server.deletePasskey()
			app := fiber.New()
			app.Delete("/:id", func(c *fiber.Ctx) error {
				c.Locals(auth.ACCOUNT_ID, accountID.Hex())
				return handler(c)
			})
			req := httptest.NewRequest("DELETE", "/"+credentialID.Hex(), bytes.NewReader([]byte(tt.body)))
			req.Header.Set("Content-Type", "application/json")

			resp, err := app.Test(req)
			suite.Require().NoError(err)
			if tt.verified {
				suite.Equal(204, resp.StatusCode)
				suite.Empty(acc.Tokens, "the reauth token is single-use")
			} else {
				suite.Equal(400, resp.StatusCode)
				suite.mockDB.AssertNotCalled(suite.T(), "DeleteCredentialByID", mock.Anything, mock.Anything, mock.Anything)
			}
			suite.mockServ.AssertExpectations(suite.T())
			suite.mockDB.AssertExpectations(suite.T())
		})
	}
}

// specRef: F8a
func (suite *WebAuthnAPITestSuite) TestDeleteLastPasskeyWithoutPasswordIsRefused() {
	server := suite.createServer()
	accountID := primitive.NewObjectID()
	credentialID := primitive.NewObjectID()
	acc := &model.Account{ID: accountID, Tokens: []model.Token{{Type: auth.TokenTypeReauthPasskeyDelete, Value: "reauth-token", ExpiresAt: time.Now().Add(time.Minute)}}}

	suite.mockDB.On("GetCredentialByID", mock.Anything, credentialID).Return(&model.Credential{ID: credentialID, AccountID: accountID}, nil).Once()
	suite.mockDB.On("GetCredentialsCount", mock.Anything, accountID).Return(1, nil).Once()
	suite.mockDB.On("GetAccountById", mock.Anything, accountID.Hex()).Return(acc, nil).Once()

	handler := server.deletePasskey()
	app := fiber.New()
	app.Delete("/:id", func(c *fiber.Ctx) error {
		c.Locals(auth.ACCOUNT_ID, accountID.Hex())
		return handler(c)
	})
	req := httptest.NewRequest("DELETE", "/"+credentialID.Hex(), bytes.NewReader([]byte(`{"reauth_token":"reauth-token"}`)))
	req.Header.Set("Content-Type", "application/json")

	resp, err := app.Test(req)
	suite.Require().NoError(err)
	suite.Equal(400, resp.StatusCode)
	payload := make(map[string]any)
	suite.Require().NoError(json.Unmarshal(readResponseBody(suite.T(), resp), &payload))
	suite.Equal(passkey.ErrLastSignInMethod.Error(), payload["error"])
	suite.Len(acc.Tokens, 1)
	suite.mockDB.AssertNotCalled(suite.T(), "DeleteCredentialByID", mock.Anything, mock.Anything, mock.Anything)
	suite.mockDB.AssertExpectations(suite.T())
}

// An account that no longer exists answers 404 through the wrapped not-found error.
// specRef: L12
func (suite *WebAuthnAPITestSuite) TestDeletePasskeyOfMissingAccountIsNotFound() {
	server := suite.createServer()
	accountID := primitive.NewObjectID()
	credentialID := primitive.NewObjectID()

	suite.mockDB.On("GetCredentialByID", mock.Anything, credentialID).Return(&model.Credential{ID: credentialID, AccountID: accountID}, nil).Once()
	suite.mockDB.On("GetCredentialsCount", mock.Anything, accountID).Return(1, nil).Once()
	suite.mockDB.On("GetAccountById", mock.Anything, accountID.Hex()).Return(nil, dbErrors.ErrAccountNotFound).Once()

	handler := server.deletePasskey()
	app := fiber.New()
	app.Delete("/:id", func(c *fiber.Ctx) error {
		c.Locals(auth.ACCOUNT_ID, accountID.Hex())
		return handler(c)
	})
	req := httptest.NewRequest("DELETE", "/"+credentialID.Hex(), bytes.NewReader([]byte(`{"reauth_token":"reauth-token"}`)))
	req.Header.Set("Content-Type", "application/json")

	resp, err := app.Test(req)
	suite.Require().NoError(err)
	suite.Equal(404, resp.StatusCode)
	payload := make(map[string]any)
	suite.Require().NoError(json.Unmarshal(readResponseBody(suite.T(), resp), &payload))
	suite.Equal(ErrResourceNotFound.Error(), payload["error"])
	suite.mockDB.AssertNotCalled(suite.T(), "DeleteCredentialByID", mock.Anything, mock.Anything, mock.Anything)
	suite.mockDB.AssertExpectations(suite.T())
}

// The passkey list carries, per credential, whether its latest ceremony verified the user,
// and nothing of the stored key material.
// specRef: F7
func (suite *WebAuthnAPITestSuite) TestGetPasskeysReportsUserVerification() {
	server := suite.createServer()
	accountID := primitive.NewObjectID()
	created := time.Date(2026, 10, 1, 12, 0, 0, 0, time.UTC)
	verified := model.Credential{ID: primitive.NewObjectID(), CredentialID: []byte{0x01}, PublicKey: []byte{0xAA}, AccountID: accountID, CreatedAt: created,
		Flags: model.CredentialFlags{UserPresent: true, UserVerified: true}}
	unverified := model.Credential{ID: primitive.NewObjectID(), CredentialID: []byte{0x02}, PublicKey: []byte{0xBB}, AccountID: accountID, CreatedAt: created,
		Flags: model.CredentialFlags{UserPresent: true}}
	suite.mockDB.On("GetCredentials", mock.Anything, accountID).Return([]model.Credential{verified, unverified}, nil).Once()

	handler := server.getPasskeys()
	app := fiber.New()
	app.Get("/", func(c *fiber.Ctx) error {
		c.Locals(auth.ACCOUNT_ID, accountID.Hex())
		return handler(c)
	})

	resp, err := app.Test(httptest.NewRequest("GET", "/", nil))
	suite.Require().NoError(err)
	suite.Equal(200, resp.StatusCode)
	suite.JSONEq(`[
		{"id": "`+verified.ID.Hex()+`", "created_at": "2026-10-01T12:00:00Z", "user_verified": true},
		{"id": "`+unverified.ID.Hex()+`", "created_at": "2026-10-01T12:00:00Z", "user_verified": false}
	]`, string(readResponseBody(suite.T(), resp)))
}
