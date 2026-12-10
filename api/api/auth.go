package api

import (
	"errors"
	"strings"
	"time"

	"github.com/gofiber/fiber/v2"
	"github.com/ivpn/dns/api/api/requests"
	dbErrors "github.com/ivpn/dns/api/db/errors"
	"github.com/ivpn/dns/api/internal/auth"
	"github.com/ivpn/dns/api/model"
	"github.com/ivpn/dns/api/service/account"
	"github.com/rs/zerolog/log"
)

// @Summary Login
// @Description Login endpoint
// @Tags Authentication
// @Accept json
// @Produce json
// @Param body body requests.LoginBody true "Login request"
// @Param x-sessions-remove header string false "Remove all active sessions before logging in"
// @Success 200
// @Failure 400 {object} ErrResponse
// @Failure 401 {object} ErrResponse
// @Failure 500 {object} ErrResponse
// @Router /api/v1/login [post]
func (s *APIServer) login() fiber.Handler {
	handler := func(c *fiber.Ctx) error {
		p := new(requests.LoginBody)
		if err := c.BodyParser(p); err != nil {
			return HandleError(c, err, ErrInvalidRequestBody.Error())
		}

		errMsg := "Failed to login"
		errMsgs := s.Validator.ValidateRequest(c, p, errMsg)
		if len(errMsgs) > 0 {
			return HandleError(c, ErrInvalidRequestBody, strings.Join(errMsgs, " and "))
		}

		acc, err := s.Db.GetAccountByEmail(c.UserContext(), p.Email)
		if err != nil {
			if errors.Is(err, dbErrors.ErrAccountNotFound) {
				// don't give too much details about account missing
				return c.SendStatus(fiber.StatusUnauthorized)
			}
			log.Ctx(c.UserContext()).Err(err).Msg("Failed to get account by email")
			return c.SendStatus(fiber.StatusInternalServerError)
		}

		if acc.Password == nil || strings.TrimSpace(p.Password) == "" {
			return c.SendStatus(fiber.StatusUnauthorized)
		}
		if !auth.CheckPasswordHash(p.Password, *acc.Password) {
			return c.SendStatus(fiber.StatusUnauthorized)
		}

		mfa := &model.MfaData{OTP: p.OTP}
		if acc.MFA.TOTP.Enabled && mfa.OTP == "" {
			return HandleError(c, account.ErrTOTPRequired, account.ErrTOTPRequired.Error())
		}

		// Every other refusal comes before the 2FA check, so a refused login never
		// uses a backup code up. Sessions are removed only once the code has passed.
		removeSessions := auth.GetHeaderSessionsRemove(c)
		if !removeSessions {
			count, err := s.Service.CountSessionsByAccountID(c.UserContext(), acc.ID.Hex())
			if err != nil {
				log.Ctx(c.UserContext()).Err(err).Msg("Failed to count sessions")
				return c.SendStatus(fiber.StatusInternalServerError)
			}
			if count >= s.Config.API.SessionLimit {
				return HandleError(c, ErrSessionsLimitReached, ErrSessionsLimitReached.Error())
			}
		}

		if err := s.Service.MfaCheck(c.UserContext(), acc, mfa); err != nil {
			return HandleError(c, err, account.ErrTOTPRequired.Error())
		}

		if removeSessions {
			if err := s.Service.EndOtherSessions(c.UserContext(), acc.ID.Hex(), ""); err != nil {
				log.Ctx(c.UserContext()).Err(err).Msg("Failed to remove existing sessions")
				return c.SendStatus(fiber.StatusInternalServerError)
			}
		}

		expires := time.Now().Add(s.Config.API.SessionExpirationTime)
		// Save the session
		sessionData := model.SessionPayload{
			UserID:  acc.WebAuthnID(),
			Expires: expires,
		}

		token, err := model.GenSessionToken()
		if err != nil {
			return c.Status(400).JSON(fiber.Map{
				"error": ErrSaveSession,
			})
		}

		err = s.Service.SaveSession(c.UserContext(), sessionData, token, acc.ID.Hex())
		if err != nil {
			return c.Status(400).JSON(fiber.Map{
				"error": ErrSaveSession,
			})
		}

		// Set the token in encrypted cookie
		c.Cookie(&fiber.Cookie{
			Name:     auth.AUTH_COOKIE,
			Value:    token,
			HTTPOnly: true,
			Secure:   true,
			SameSite: fiber.CookieSameSiteLaxMode,
			MaxAge:   int(s.Config.API.SessionExpirationTime.Seconds()),
			Expires:  expires,
		})

		return c.SendStatus(fiber.StatusOK)
	}
	return handler
}

// @Summary Logout
// @Description Logout endpoint
// @Tags Authentication
// @Produce json
// @Success 200
// @Failure 400 {object} ErrResponse
// @Failure 500 {object} ErrResponse
// @Router /api/v1/accounts/logout [post]
func (s *APIServer) logout() fiber.Handler {
	handler := func(c *fiber.Ctx) error {
		sessionToken, ok := c.Locals(auth.SESSION_TOKEN).(string)
		if !ok || sessionToken == "" {
			return c.SendStatus(fiber.StatusUnauthorized)
		}
		accountID, ok := c.Locals(auth.ACCOUNT_ID).(string)
		if !ok || accountID == "" {
			return c.SendStatus(fiber.StatusUnauthorized)
		}

		if err := s.Service.Logout(c.UserContext(), accountID, sessionToken); err != nil {
			return HandleError(c, err, ErrDeleteSession.Error())
		}

		ClearCookies(c, auth.AUTH_COOKIE)

		return c.SendStatus(fiber.StatusOK)
	}
	return handler
}

// ClearCookies clears cookies by setting them to expire in the past.
// Flags must match the original cookie attributes for the browser to clear them.
// Workaround for clearing cookies: https://github.com/gofiber/fiber/issues/1127
func ClearCookies(c *fiber.Ctx, key ...string) {
	for i := range key {
		c.Cookie(&fiber.Cookie{
			Name:     key[i],
			Expires:  time.Now().Add(-time.Hour * 24),
			Value:    "",
			HTTPOnly: true,
			Secure:   true,
			SameSite: fiber.CookieSameSiteLaxMode,
		})
	}
}
