package service

import (
	"context"
	"errors"

	"github.com/ivpn/dns/api/api/requests"
	dbErrors "github.com/ivpn/dns/api/db/errors"
	"github.com/ivpn/dns/api/internal/auth"
	"github.com/ivpn/dns/api/internal/reauth"
	"github.com/ivpn/dns/api/model"
)

var (
	ErrGetSession    = errors.New("could not get session by token")
	ErrSaveSession   = errors.New("could not save session")
	ErrDeleteSession = errors.New("could not delete sessions")
)

func (s *Service) GetSession(ctx context.Context, token string) (model.Session, bool, error) {
	session, exists, err := s.Store.GetSession(ctx, token)
	if err != nil {
		return model.Session{}, false, ErrGetSession
	}

	return session, exists, nil
}

func (s *Service) SaveSession(ctx context.Context, session model.SessionPayload, token string, accID string) error {
	err := s.Store.SaveSession(ctx, session, token, accID)
	if err != nil {
		return ErrSaveSession
	}

	return nil
}

// Logout ends the session sessionToken of account accID. Reauth tokens are
// not bound to a session, so every outstanding one of the account is removed
// first; if that fails the session is kept and the client can retry.
func (s *Service) Logout(ctx context.Context, accID, sessionToken string) error {
	if err := s.Store.ClearReauthTokens(ctx, accID); err != nil && !errors.Is(err, dbErrors.ErrAccountNotFound) {
		return err
	}
	return s.DeleteSession(ctx, sessionToken)
}

func (s *Service) DeleteSession(ctx context.Context, token string) error {
	err := s.Store.DeleteSession(ctx, token)
	if err != nil {
		return ErrDeleteSession
	}

	return nil
}

func (s *Service) CountSessionsByAccountID(ctx context.Context, accID string) (int64, error) {
	count, err := s.Store.CountSessionsByAccountID(ctx, accID)
	if err != nil {
		return 0, err
	}

	return count, nil
}
func (s *Service) DeleteSessionsByAccountID(ctx context.Context, accID string) error {
	err := s.Store.DeleteSessionsByAccountID(ctx, accID)
	if err != nil {
		return ErrDeleteSession
	}

	return nil
}

// DeleteOtherSessions signs out every session but the current one once the
// account owner presents a reauth token of purpose sessions_delete.
func (s *Service) DeleteOtherSessions(ctx context.Context, accID, currentToken string, req requests.SessionsDeleteRequest) error {
	if err := reauth.VerifyAndRemoveAll(ctx, s.Store, reauth.Params{
		AccountId:   accID,
		TokenType:   auth.TokenTypeReauthSessionsDelete,
		ReauthToken: req.ReauthToken,
	}); err != nil {
		return err
	}
	return s.DeleteSessionsByAccountIDExceptCurrent(ctx, accID, currentToken)
}

// EndOtherSessions signs out every session of the account except keepToken (every
// session when it is empty) and, as Logout does, first removes every outstanding reauth token.
func (s *Service) EndOtherSessions(ctx context.Context, accID, keepToken string) error {
	if err := s.Store.ClearReauthTokens(ctx, accID); err != nil && !errors.Is(err, dbErrors.ErrAccountNotFound) {
		return err
	}
	if keepToken == "" {
		return s.DeleteSessionsByAccountID(ctx, accID)
	}
	return s.DeleteSessionsByAccountIDExceptCurrent(ctx, accID, keepToken)
}

func (s *Service) DeleteSessionsByAccountIDExceptCurrent(ctx context.Context, accID, currentToken string) error {
	err := s.Store.DeleteSessionsByAccountIDExceptCurrent(ctx, accID, currentToken)
	if err != nil {
		return ErrDeleteSession
	}

	return nil
}
