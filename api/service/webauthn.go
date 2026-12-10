package service

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net/http"
	"time"

	"github.com/ivpn/dns/api/internal/auth"
	"github.com/ivpn/dns/api/internal/reauth"
	"github.com/ivpn/dns/api/internal/utils"
	"github.com/ivpn/dns/api/internal/webauthn"
	"github.com/ivpn/dns/api/model"
	"github.com/ivpn/dns/api/service/account"
	"github.com/ivpn/dns/api/service/passkey"
	"go.mongodb.org/mongo-driver/bson/primitive"
)

// passkeyUser describes acc and the credentials it holds to the relying party.
func passkeyUser(acc *model.Account, credentials []model.Credential) webauthn.User {
	return webauthn.User{
		AccountID:   acc.ID,
		Handle:      acc.WebAuthnID(),
		Name:        acc.WebAuthnName(),
		DisplayName: acc.WebAuthnDisplayName(),
		Credentials: credentials,
	}
}

// accountLoader returns a UserLoader that reads the ceremony's account, into *acc
// when acc is set, and, when getCredentials is set, the credentials it holds.
func (s *Service) accountLoader(acc **model.Account, getCredentials func(context.Context, primitive.ObjectID) ([]model.Credential, error)) webauthn.UserLoader {
	return func(ctx context.Context, accountID string) (webauthn.User, error) {
		account, err := s.Store.GetAccount(ctx, accountID)
		if err != nil {
			return webauthn.User{}, fmt.Errorf("failed to get account: %w", err)
		}
		var credentials []model.Credential
		if getCredentials != nil {
			credentials, err = getCredentials(ctx, account.ID)
			if err != nil {
				return webauthn.User{}, fmt.Errorf("failed to get credentials: %w", err)
			}
		}
		if acc != nil {
			*acc = account
		}
		return passkeyUser(account, credentials), nil
	}
}

// ceremonyError wraps a refused finish call in the endpoint's refusalErr, keeping
// err in the chain for the log. Other errors are returned unchanged.
func ceremonyError(err error, refusalErr *passkey.PasskeyError) error {
	if webauthn.IsRefusal(err) {
		return fmt.Errorf("%w: %w", refusalErr, err)
	}
	return err
}

// BeginRegistration starts the WebAuthn registration process.
// subID is the external subscription ID from the signup request; it is kept with
// the ceremony so FinishRegistration can forward it to the webhook.
func (s *Service) BeginRegistration(ctx context.Context, account *model.Account, subID string) (*webauthn.CredentialCreation, string, error) {
	return s.Webauthn.BeginRegistration(ctx, passkeyUser(account, nil), subID)
}

// FinishRegistration completes the WebAuthn registration process
func (s *Service) FinishRegistration(ctx context.Context, token string, httpReq *http.Request, paSessionID string) error {
	var account *model.Account
	result, err := s.Webauthn.FinishRegistration(ctx, token, s.accountLoader(&account, nil), httpReq)
	if err != nil {
		return ceremonyError(err, passkey.ErrFinishRegistration)
	}

	// Save credential
	err = s.Store.SaveCredential(ctx, result.Credential)
	if err != nil {
		return fmt.Errorf("failed to save credential: %w", err)
	}

	tokenHash := ""
	if sub, subErr := s.GetSubscription(ctx, account.ID.Hex()); subErr == nil && sub != nil {
		tokenHash = sub.TokenHash
	}

	// Use the external subID preserved in the ceremony from BeginRegistration
	if err = s.CompleteRegistration(ctx, account, result.SubID, paSessionID, tokenHash); err != nil {
		return fmt.Errorf("failed to complete registration: %w", err)
	}

	return nil
}

// BeginLogin starts the WebAuthn login process
func (s *Service) BeginLogin(ctx context.Context, email string) (*webauthn.CredentialAssertion, string, error) {
	// Get account by email
	account, err := s.Store.GetAccountByEmail(ctx, email)
	if err != nil {
		return nil, "", fmt.Errorf("failed to get account: %w", err)
	}

	// Get credentials for the account
	credentials, err := s.GetCredentials(ctx, account.ID)
	if err != nil {
		return nil, "", fmt.Errorf("failed to get credentials: %w", err)
	}

	if len(credentials) == 0 {
		return nil, "", fmt.Errorf("no credentials found for account")
	}

	return s.Webauthn.BeginLogin(ctx, passkeyUser(account, credentials))
}

func (s *Service) BeginReauth(ctx context.Context, purpose, accountId, sessionToken string) (*webauthn.CredentialAssertion, string, error) {
	limiter := s.reauthBeginLimiter(sessionToken, purpose)
	if err := limiter.Tick(); err != nil {
		return nil, "", err
	}
	if !limiter.IsAllowed() {
		return nil, "", account.ErrReauthRateLimited
	}

	// Get account
	acc, err := s.GetAccount(ctx, accountId)
	if err != nil {
		return nil, "", err
	}

	if _, ok := reauth.TokenType(purpose); !ok {
		return nil, "", fmt.Errorf("unsupported reauth purpose: %s", purpose)
	}
	if err := passkeyMaySetPassword(acc, purpose); err != nil {
		return nil, "", err
	}

	credentials, err := s.GetCredentials(ctx, acc.ID)
	if err != nil {
		return nil, "", fmt.Errorf("failed to get credentials: %w", err)
	}
	if len(credentials) == 0 {
		return nil, "", fmt.Errorf("no credentials found for account")
	}

	return s.Webauthn.BeginReauth(ctx, passkeyUser(acc, credentials), purpose)
}

// passkeyMaySetPassword refuses a passkey password_set token for an account that has a
// password: changing it takes the current password and its 2FA code (POST /accounts/reauth).
// Checked at begin and again at finish, in case a password was set in between.
func passkeyMaySetPassword(acc *model.Account, purpose string) error {
	if purpose == "password_set" && acc.Password != nil {
		return account.ErrPasswordChangeNeedsPassword
	}
	return nil
}

// FinishReauth completes the WebAuthn reauthentication process and issues a reauth token
func (s *Service) FinishReauth(ctx context.Context, accountID, sessionToken, tmpToken string, httpReq *http.Request) (*model.Token, error) {
	var acc *model.Account
	result, err := s.Webauthn.FinishReauth(ctx, tmpToken, accountID, s.accountLoader(&acc, s.Store.GetCredentials), httpReq)
	if err = s.recordAssertion(ctx, acc, result, ceremonyError(err, passkey.ErrFinishReauth)); err != nil {
		return nil, err
	}

	if err := passkeyMaySetPassword(acc, result.Purpose); err != nil {
		return nil, err
	}
	reauthTok, err := reauth.New(result.Purpose)
	if err != nil {
		return nil, err
	}
	if err = s.Store.AddReauthToken(ctx, acc.ID.Hex(), *reauthTok, time.Now()); err != nil {
		return nil, err
	}
	// The token is already issued, so a failed reset only leaves the count as it was.
	limiter := s.reauthBeginLimiter(sessionToken, result.Purpose)
	_ = limiter.Reset()
	return reauthTok, nil
}

// reauthBeginLimiter counts unfinished passkey reauth ceremonies per session and purpose, so
// one session's begins never block another session's. Keyed by a hash: the session token is a credential.
func (s *Service) reauthBeginLimiter(sessionToken, purpose string) utils.IDLimiter {
	sum := sha256.Sum256([]byte(sessionToken))
	return utils.IDLimiter{Cache: s.Cache, ID: hex.EncodeToString(sum[:]), Label: "reauth_" + purpose + "_begin", Max: s.Cfg.Service.IdLimiterMax, Exp: s.Cfg.Service.IdLimiterExpiration}
}

// FinishLogin completes the WebAuthn login process
func (s *Service) FinishLogin(ctx context.Context, tmpToken string, httpReq *http.Request, saveSession bool) (*model.Account, string, string, error) {
	var account *model.Account
	result, err := s.Webauthn.FinishLogin(ctx, tmpToken, s.accountLoader(&account, s.Store.GetCredentials), httpReq)
	if err = s.recordAssertion(ctx, account, result, ceremonyError(err, passkey.ErrFinishLogin)); err != nil {
		return nil, "", "", err
	}
	purpose := result.Purpose

	// Save the session
	sessionData := model.SessionPayload{
		UserID:  account.WebAuthnID(),
		Expires: time.Now().Add(s.Cfg.API.SessionExpirationTime), // TODO: improve
	}

	if saveSession {
		token, err := model.GenSessionToken()
		if err != nil {
			return nil, "", purpose, fmt.Errorf("failed to generate session token: %w", err)
		}

		err = s.SaveSession(ctx, sessionData, token, account.ID.Hex())
		if err != nil {
			return nil, "", purpose, fmt.Errorf("failed to save session: %w", err)
		}

		return account, token, "", nil
	}
	return account, "", purpose, nil
}

// recordAssertion stores the new signature counter and the flags of the credential a
// verified login or reauth asserted. It returns err unchanged when the finish call failed.
func (s *Service) recordAssertion(ctx context.Context, account *model.Account, result *webauthn.Result, err error) error {
	if err != nil {
		return err
	}
	if err := s.Store.UpdateCredential(ctx, result.CredentialID, account.ID, result.SignCount, result.Flags); err != nil {
		return fmt.Errorf("failed to update credential: %w", err)
	}
	return nil
}

// BeginAddPasskey starts the process of adding a new passkey to an existing account
// The account owner must first present a reauth token issued for passkey_add, so a session
// alone cannot add a credential.
func (s *Service) BeginAddPasskey(ctx context.Context, accountID string, reauthToken *string) (*webauthn.CredentialCreation, string, error) {
	account, err := reauth.Verify(ctx, s.Store, reauth.Params{
		AccountId:        accountID,
		TokenType:        auth.TokenTypeReauthPasskeyAdd,
		ReauthToken:      reauthToken,
		PersistOnConsume: true,
	})
	if err != nil {
		return nil, "", err
	}

	// Get existing credentials for the account
	credentials, err := s.GetCredentials(ctx, account.ID)
	if err != nil {
		return nil, "", fmt.Errorf("failed to get credentials: %w", err)
	}

	return s.Webauthn.BeginAddPasskey(ctx, passkeyUser(account, credentials))
}

// FinishAddPasskey completes the process of adding a new passkey to an existing account
func (s *Service) FinishAddPasskey(ctx context.Context, accountID, token string, httpReq *http.Request) error {
	result, err := s.Webauthn.FinishAddPasskey(ctx, token, accountID, s.accountLoader(nil, s.GetCredentials), httpReq)
	if err != nil {
		return ceremonyError(err, passkey.ErrFinishAddPasskey)
	}

	// Save the new credential
	return s.SaveCredential(ctx, result.Credential)
}

// GetPasskeysForAccount retrieves passkeys for an account (excluding sensitive data)
func (s *Service) GetPasskeysForAccount(ctx context.Context, accountID primitive.ObjectID) ([]model.Credential, error) {
	// Get credentials from repository
	credentials, err := s.GetCredentials(ctx, accountID)
	if err != nil {
		return nil, fmt.Errorf("failed to get credentials: %w", err)
	}

	return credentials, nil
}

// DeletePasskeyByID deletes a passkey by its ID, ensuring it belongs to the account
// The account owner must present a reauth token issued for passkey_delete. Ownership is
// checked first so a token is not consumed by a request that cannot succeed.
func (s *Service) DeletePasskeyByID(ctx context.Context, credentialID primitive.ObjectID, accountID primitive.ObjectID, reauthToken *string) error {
	// Verify the credential belongs to the account before deletion
	credential, err := s.Store.GetCredentialByID(ctx, credentialID)
	if err != nil {
		return fmt.Errorf("failed to get credential: %w", err)
	}

	if credential.AccountID != accountID {
		return fmt.Errorf("credential does not belong to account")
	}

	if err := s.ensureAnotherSignInMethod(ctx, accountID); err != nil {
		return err
	}

	// Tokens issued before the removal may have come from this passkey.
	if err := reauth.VerifyAndRemoveAll(ctx, s.Store, reauth.Params{
		AccountId:   accountID.Hex(),
		TokenType:   auth.TokenTypeReauthPasskeyDelete,
		ReauthToken: reauthToken,
	}); err != nil {
		return err
	}

	// Delete the credential
	err = s.DeleteCredentialByID(ctx, credentialID, accountID)
	if err != nil {
		return fmt.Errorf("failed to delete credential: %w", err)
	}

	return nil
}

// ensureAnotherSignInMethod refuses removing a passkey that is the account's only way to
// sign in: the last credential on an account without a password.
func (s *Service) ensureAnotherSignInMethod(ctx context.Context, accountID primitive.ObjectID) error {
	count, err := s.Store.GetCredentialsCount(ctx, accountID)
	if err != nil {
		return fmt.Errorf("failed to count credentials: %w", err)
	}
	if count > 1 {
		return nil
	}
	acc, err := s.Store.GetAccountById(ctx, accountID.Hex())
	if err != nil {
		return fmt.Errorf("failed to get account: %w", err)
	}
	if acc.Password == nil {
		return passkey.ErrLastSignInMethod
	}
	return nil
}
