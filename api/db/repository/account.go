package repository

import (
	"context"
	"time"

	"github.com/ivpn/dns/api/model"
)

// AccountRepository represents a Account repository
type AccountRepository interface {
	CreateAccount(ctx context.Context, email, password, accountId, profileId string) (*model.Account, error)
	UpdateAccount(ctx context.Context, account *model.Account) (*model.Account, error)
	GetAccountById(ctx context.Context, accountId string) (*model.Account, error)
	GetAccountByEmail(ctx context.Context, email string) (*model.Account, error)
	GetAccountByToken(ctx context.Context, token, tokenType string) (*model.Account, error)
	DeleteAccountById(ctx context.Context, accountId string) error
	UpdateDeletionCode(ctx context.Context, accountId string, code string, expiresAt time.Time) error
	GetAccount(ctx context.Context, accountId string) (*model.Account, error)
	AddProfileToAccount(ctx context.Context, accountId string, profileId string) error
	RemoveProfileFromAccount(ctx context.Context, accountId string, profileId string) error
	// AddReauthToken adds a reauth token in one update that also removes the expired
	// reauth tokens, so a concurrent write neither loses it nor restores another token;
	// errors.ErrAccountNotFound when there is no such account.
	AddReauthToken(ctx context.Context, accountId string, token model.Token, now time.Time) error
	// ClearReauthTokens removes every reauth token of the account in one update that
	// writes no other field; errors.ErrAccountNotFound when there is no such account.
	ClearReauthTokens(ctx context.Context, accountId string) error
	// ConsumeReauthTokens removes every reauth token of the account in one update,
	// only while it holds the token of tokenType and value unexpired at now, so the
	// token is used once; errors.ErrTokenNotFound otherwise.
	ConsumeReauthTokens(ctx context.Context, accountId, tokenType, value string, now time.Time) error

	// EnableTOTP stores the sealed secret and backup-code digests, enables TOTP
	// and removes every reauth token in the same update; errors.ErrTOTPStateChanged
	// when TOTP is already enabled.
	EnableTOTP(ctx context.Context, accountId, sealedSecret string, backupCodeHashes []string) error
	// DisableTOTP disables TOTP and removes every stored secret and backup
	// code, if the 2FA state still matches proof (a backup code in proof is
	// still unused); errors.ErrTOTPStateChanged otherwise.
	DisableTOTP(ctx context.Context, accountId string, proof model.TOTPProof) error
	// ReplaceBackupCodes replaces every backup code with backupCodeHashes and
	// clears the legacy-codes marker, under the same condition as DisableTOTP.
	ReplaceBackupCodes(ctx context.Context, accountId string, proof model.TOTPProof, backupCodeHashes []string) error
	// ConsumeBackupCode atomically moves a digest from unused to used; false
	// when the account has no such unused code.
	ConsumeBackupCode(ctx context.Context, accountId, backupCodeHash string) (bool, error)
	// ConsumeLegacyBackupCode is ConsumeBackupCode for plaintext codes of
	// accounts not yet converted by the TOTP storage migration.
	ConsumeLegacyBackupCode(ctx context.Context, accountId, backupCode string) (bool, error)
}
