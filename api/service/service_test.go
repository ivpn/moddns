package service

import (
	"context"
	"errors"
	"testing"

	"github.com/ivpn/dns/api/api/requests"
	"github.com/ivpn/dns/api/mocks"
	"github.com/stretchr/testify/mock"
	"github.com/stretchr/testify/require"
)

// Service.DeleteAccount must run inner account-deletion before session cleanup
// and propagate errors from either step. Sessions are removed via Store
// (db.Db), not via the SessionServicer interface — the wrapper delegates
// through Service.DeleteSessionsByAccountID which calls s.Store.

func TestServiceDeleteAccount_InnerErrorShortCircuitsSessions(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	accountID := "507f1f77bcf86cd799439011"
	req := requests.AccountDeletionRequest{DeletionCode: "DELETE123"}
	innerErr := errors.New("inner failure")

	accountSrv := mocks.NewAccountServicer(t)
	store := mocks.NewDb(t)
	svc := &Service{Store: store, AccountServicer: accountSrv}

	accountSrv.On("DeleteAccount", ctx, accountID, req).Return(innerErr).Once()

	err := svc.DeleteAccount(ctx, accountID, req)
	require.ErrorIs(t, err, innerErr)
	store.AssertNotCalled(t, "DeleteSessionsByAccountID", mock.Anything, mock.Anything)
}

func TestServiceDeleteAccount_SuccessDeletesSessions(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	accountID := "507f1f77bcf86cd799439011"
	req := requests.AccountDeletionRequest{DeletionCode: "DELETE123"}

	accountSrv := mocks.NewAccountServicer(t)
	store := mocks.NewDb(t)
	svc := &Service{Store: store, AccountServicer: accountSrv}

	accountSrv.On("DeleteAccount", ctx, accountID, req).Return(nil).Once()
	store.On("DeleteSessionsByAccountID", ctx, accountID).Return(nil).Once()

	err := svc.DeleteAccount(ctx, accountID, req)
	require.NoError(t, err)
}

func TestServiceDeleteAccount_PropagatesSessionDeleteError(t *testing.T) {
	t.Parallel()

	ctx := context.Background()
	accountID := "507f1f77bcf86cd799439011"
	req := requests.AccountDeletionRequest{DeletionCode: "DELETE123"}
	sessionErr := errors.New("session cleanup failed")

	accountSrv := mocks.NewAccountServicer(t)
	store := mocks.NewDb(t)
	svc := &Service{Store: store, AccountServicer: accountSrv}

	accountSrv.On("DeleteAccount", ctx, accountID, req).Return(nil).Once()
	store.On("DeleteSessionsByAccountID", ctx, accountID).Return(sessionErr).Once()

	// Service.DeleteSessionsByAccountID wraps the store error as ErrDeleteSession.
	err := svc.DeleteAccount(ctx, accountID, req)
	require.ErrorIs(t, err, ErrDeleteSession)
}

// Signing out other sessions at login removes outstanding reauth tokens first and keeps
// every session when that fails. specRef: api-endpoint-behaviour.md A1, A5
func TestServiceEndOtherSessions(t *testing.T) {
	t.Parallel()
	ctx := context.Background()
	accountID := "507f1f77bcf86cd799439011"

	store := mocks.NewDb(t)
	svc := &Service{Store: store}
	store.On("ClearReauthTokens", ctx, accountID).Return(nil).Twice()
	store.On("DeleteSessionsByAccountID", ctx, accountID).Return(nil).Once()
	store.On("DeleteSessionsByAccountIDExceptCurrent", ctx, accountID, "keep").Return(nil).Once()
	require.NoError(t, svc.EndOtherSessions(ctx, accountID, ""))
	require.NoError(t, svc.EndOtherSessions(ctx, accountID, "keep"))

	failing := mocks.NewDb(t)
	writeErr := errors.New("write failed")
	failing.On("ClearReauthTokens", ctx, accountID).Return(writeErr).Once()
	require.ErrorIs(t, (&Service{Store: failing}).EndOtherSessions(ctx, accountID, ""), writeErr)
	failing.AssertNotCalled(t, "DeleteSessionsByAccountID", mock.Anything, mock.Anything)
}
